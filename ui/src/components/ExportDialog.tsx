import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { Dialog } from 'radix-ui'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'

import { api, type ExportRun } from '@/api'
import { Button, QUIET_LINK, SMALL_OUTLINE } from '@/components/ui/button'
import { Field, Input, PanelSection, Select, SliderField, SwitchField, ToggleGroup } from '@/components/ui/controls'
import { DISABLED } from '@/components/Shell'
import { lostWords, onSaved, savedWords, saveFile, savePlace, showSaved, type SavedFile } from '@/lib/saving'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

/* Export: pictures written out as PNG, JPEG
 * or WebP, smaller when asked, their generation settings kept or taken off, a watermark stamped
 * on. They go where Settings, Storage says for exports: one file, or of many a zip or each by
 * itself. The choices
 * are kept for the next time; whether the settings go with the pictures is asked once. */

type Place = 'top-left' | 'top' | 'top-right' | 'left' | 'centre' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right'
const PLACES: Place[] = ['top-left', 'top', 'top-right', 'left', 'centre', 'right', 'bottom-left', 'bottom', 'bottom-right']
const PLACE_NAMES: Record<Place, string> = {
  'top-left': t('Top left'),
  top: t('Top'),
  'top-right': t('Top right'),
  left: t('Left'),
  centre: t('Centre'),
  right: t('Right'),
  'bottom-left': t('Bottom left'),
  bottom: t('Bottom'),
  'bottom-right': t('Bottom right'),
}

export interface ExportChoices {
  format: 'png' | 'jpeg' | 'webp'
  quality: number
  lossless: boolean
  /** null: as made. */
  long_side: number | null
  /** null until the user says. */
  words: boolean | null
  names: string
  mark: {
    kind: 'none' | 'text' | 'picture'
    text: string
    font: string
    colour: string
    edge: 'none' | 'outline' | 'shadow'
    picture: string
    place: Place
    margin: number
    size: number
    opacity: number
  }
  /** Many pictures: in one archive, or each a file (only in the app's window). */
  many: 'zip' | 'files'
}

const KEY = 'nyxdiffusion.export'
export const FIRST: ExportChoices = {
  format: 'png',
  quality: 92,
  lossless: false,
  long_side: null,
  words: null,
  names: '{seed}',
  mark: { kind: 'none', text: '', font: '', colour: '#ffffff', edge: 'outline', picture: '', place: 'bottom-right', margin: 3, size: 5, opacity: 60 },
  many: 'zip',
}

/** Choices kept earlier: what is not known now is dropped, and a folder chosen then means files. */
function known(kept: Partial<ExportChoices> & { to?: string; folder?: string }): ExportChoices {
  const { to, folder: _, ...rest } = kept
  return { ...FIRST, ...(to === 'folder' && { many: 'files' as const }), ...rest, mark: { ...FIRST.mark, ...(kept.mark ?? {}) } }
}

function stored(): ExportChoices {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) ?? 'null')
    if (kept && typeof kept === 'object') return known(kept)
  } catch {
    // A broken setting is forgotten.
  }
  return FIRST
}

/** What the server is sent: the choices without where they go. */
const settingsOf = (choices: ExportChoices, words: boolean) => ({
  format: choices.format,
  quality: choices.quality,
  lossless: choices.lossless,
  long_side: choices.long_side,
  words,
  names: choices.names,
  mark: choices.mark,
})

/** Ready choices for what people export for. The watermark is the one set up already, where one is asked for. */
const marked = (mark: ExportChoices['mark']): ExportChoices['mark'] => {
  const there = { none: false, text: !!mark.text.trim(), picture: !!mark.picture }
  return { ...mark, kind: there[mark.kind] ? mark.kind : there.text ? 'text' : there.picture ? 'picture' : 'none' }
}
const READY: { name: string; hint: string; /** Said to come with the watermark. */ marked?: boolean; of: (now: ExportChoices) => Partial<ExportChoices> }[] = [
  { name: t('Original'), hint: t('PNG as made, with the generation settings'), of: (now) => ({ format: 'png', long_side: null, words: true, mark: { ...now.mark, kind: 'none' } }) },
  { name: t('Post'), hint: t('JPEG 95 %, without the generation settings, with your watermark'), marked: true, of: (now) => ({ format: 'jpeg', quality: 95, long_side: null, words: false, mark: marked(now.mark) }) },
  { name: t('Preview'), hint: t('WebP 80 %, at most 1280 px, without the generation settings, with your watermark'), marked: true, of: (now) => ({ format: 'webp', quality: 80, lossless: false, long_side: 1280, words: false, mark: marked(now.mark) }) },
]
const PRESETS_KEY = 'nyxdiffusion.exportPresets'
type Preset = { name: string; choices: Partial<ExportChoices> }
function storedPresets(): Preset[] {
  try {
    const kept = JSON.parse(window.localStorage.getItem(PRESETS_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((one) => one && typeof one.name === 'string' && one.choices && typeof one.choices === 'object') : []
  } catch {
    return []
  }
}

/** What may stand in the name of a file, with what it becomes. */
const VARIABLES: [string, string][] = [
  ['{seed}', t('the seed')],
  ['{name}', t('the name of the file it was opened from; the seed of one made here')],
  ['{model}', t('the checkpoint')],
  ['{index}', '001, 002, 003…'],
  ['{n}', '1, 2, 3…'],
  ['{date}', t('the day it was made')],
  ['{id}', t('its id in the library')],
]

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const ARROW = 'flex size-7 items-center justify-center rounded-md outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const PRESET = SMALL_OUTLINE

/** The export window opened from a menu that closes, over whatever is on the page. */
const useExport = create<{ ids: string[] | null }>(() => ({ ids: null }))
export const openExport = (ids: string[]) => useExport.setState({ ids })
/** Kept for the next opening; a browser that keeps nothing, or is full, does not stop the export. */
const keepHere = (key: string, value: unknown) => {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // For this opening only.
  }
}

export function ExportHost() {
  const ids = useExport((state) => state.ids)
  return ids?.length ? <Exporting ids={ids} close={() => useExport.setState({ ids: null })} /> : null
}

/** `ids`: the pictures, or how to ask for them when they are more than the page holds. */
export function ExportDialog({ ids, label, hint, row, onDone }: { ids: string[] | (() => Promise<string[]>); label: string; hint: string; row: string; onDone?: () => void }) {
  const [open, setOpen] = useState<string[] | null>(null)
  const [asking, setAsking] = useState(false)
  const start = () => {
    if (Array.isArray(ids)) return setOpen(ids)
    setAsking(true)
    ids()
      .then((found) => found.length && setOpen(found))
      .catch((error) => useStore.setState({ error: said(error) }))
      .finally(() => setAsking(false))
  }
  return (
    <>
      <button type="button" onClick={start} title={hint} className={row} disabled={asking || (Array.isArray(ids) && ids.length === 0)}>
        {label}</button>
      {open && (
        <Exporting
          ids={open}
          close={() => {
            setOpen(null)
            onDone?.()
          }}
        />
      )}
    </>
  )
}

function Exporting({ ids, close }: { ids: string[]; close: () => void }) {
  const [choices, setChoices] = useState<ExportChoices>(stored)
  const [fonts, setFonts] = useState<string[]>([])
  /** The letters of the watermark a font has none for, by its name. */
  const [lacking, setLacking] = useState<Record<string, string>>({})
  /** The font taken in place of one without the letters: said under the list. */
  const [instead, setInstead] = useState<{ was: string; now: string; letters: string } | null>(null)
  const [marks, setMarks] = useState<string[]>([])
  const [preview, setPreview] = useState<{ url: string; size: string } | null>(null)
  const [problem, setProblem] = useState('')
  /** The picture on show cannot be read: of several the others are written all the same. */
  const [unseen, setUnseen] = useState(false)
  const [run, setRun] = useState<ExportRun | null>(null)
  const [at, setAt] = useState(0) // the picture on show
  /** The file downloaded last, once the app's window has written it. */
  const [written, setFile] = useState<SavedFile | null>(null)
  useEffect(() => onSaved(setFile), [])
  /** Where exports go now; null in a browser, which decides itself. */
  const [place, setPlace] = useState<Awaited<ReturnType<typeof savePlace>>>(null)
  useEffect(() => void savePlace('exports').then(setPlace, () => undefined), [])
  const apart = ids.length > 1 && !!place && choices.many === 'files'
  const [names, setNames] = useState<{ names: string[]; numbered: number } | null>(null)
  const [presets, setPresets] = useState(storedPresets)
  const [naming, setNaming] = useState<string | null>(null)
  /** A ready choice that promises the watermark was pressed: which one there is, or that there is none, is said. */
  const [promised, setPromised] = useState(false)
  const markPart = useRef<HTMLDivElement>(null)
  const file = useRef<HTMLInputElement | null>(null)

  /** The export could not be started: it can be tried again as it is. */
  const [missed, setMissed] = useState(false)
  const change = (next: Partial<ExportChoices>) => setChoices((was) => ({ ...was, ...next }))
  const changeMark = (next: Partial<ExportChoices['mark']>) => setChoices((was) => ({ ...was, mark: { ...was.mark, ...next } }))

  const latest = useRef(choices)
  latest.current = choices
  useEffect(() => keepHere(KEY, choices), [choices])

  useEffect(() => {
    api
      .exportFonts()
      .then((answer) => {
        setFonts(answer.fonts)
        setChoices((was) => (was.mark.font && answer.fonts.includes(was.mark.font) ? was : { ...was, mark: { ...was.mark, font: answer.fonts.includes('Bangers') ? 'Bangers' : (answer.fonts[0] ?? '') } }))
      })
      .catch((error) => setProblem(said(error)))
    api
      .exportMarks()
      .then((answer) => setMarks(answer.marks))
      .catch((error) => setProblem(said(error)))
  }, [])

  // A font without the letters written would draw boxes: another one is taken, once for each text.
  const markText = choices.mark.kind === 'text' ? choices.mark.text.trim() : ''
  useEffect(() => {
    if (!markText) return setLacking({})
    let gone = false
    const timer = window.setTimeout(() => {
      api
        .exportFonts(markText)
        .then((answer) => {
          if (gone) return
          const lack = answer.lacking ?? {}
          setLacking(lack)
          const having = answer.fonts.filter((name) => !lack[name])
          const now = having.find((name) => /^(Comic Relief|PT Sans)/.test(name)) ?? having[0]
          const was = latest.current.mark.font
          if (!lack[was] || !now) return
          setInstead({ was, now, letters: lack[was] })
          changeMark({ font: now })
        })
        .catch(() => undefined) // the preview shows it all the same
    }, 250)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [markText])

  const keepPresets = (next: Preset[]) => {
    setPresets(next)
    keepHere(PRESETS_KEY, next)
  }
  const keepPreset = () => {
    const name = naming?.trim()
    setNaming(null)
    if (name) keepPresets([...presets.filter((one) => one.name !== name), { name, choices }])
  }

  // What the files will be called, asked a moment after a change.
  const namesAsked = JSON.stringify({ settings: settingsOf(choices, false), ...(apart ? { to: 'folder', folder: place.folder } : { to: 'download' }) })
  useEffect(() => {
    let gone = false
    const timer = window.setTimeout(() => {
      api
        .exportNames({ ids, ...JSON.parse(namesAsked) })
        .then((answer) => !gone && setNames(answer))
        .catch(() => !gone && setNames(null))
    }, 250)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [namesAsked, ids])

  // The picture on show as it would be exported, made anew a moment after a change.
  const wired = JSON.stringify(settingsOf(choices, false))
  useEffect(() => {
    const control = new AbortController()
    const timer = window.setTimeout(() => {
      api
        .exportPreview(ids[at], JSON.parse(wired), control.signal)
        .then(({ blob, size }) => {
          setProblem('')
          setUnseen(false)
          setPreview((was) => {
            if (was) URL.revokeObjectURL(was.url)
            return { url: URL.createObjectURL(blob), size }
          })
        })
        .catch((error) => {
          if (control.signal.aborted) return
          setProblem(said(error))
          setUnseen(true)
        })
    }, 250)
    return () => {
      window.clearTimeout(timer)
      control.abort()
    }
  }, [wired, ids, at])
  const step = (by: number) => setAt((was) => (was + by + ids.length) % ids.length)
  useEffect(() => () => setPreview((was) => (was && URL.revokeObjectURL(was.url), null)), [])

  // An export as it goes, asked after each moment until it ends.
  const running = run?.state === 'running'
  const unheard = useRef(0)
  useEffect(() => {
    if (!run || run.state !== 'running') return
    const timer = window.setTimeout(() => {
      api
        .exportRun(run.id)
        .then((answer) => {
          if (unheard.current) setProblem('')
          unheard.current = 0
          setRun(answer.run)
          // With pictures missing from it the file is saved only when asked for.
          if (answer.run.state === 'done' && answer.run.file && !answer.run.unread) {
            saveFile(api.exportFileUrl(answer.run.id), answer.run.file_name)
          }
        })
        .catch((error) => {
          // One question that got no answer is asked again; after some the window is let go.
          unheard.current += 1
          setProblem(said(error))
          setRun((was) => was && (unheard.current < 8 ? { ...was } : { ...was, state: 'failed', why: said(error) }))
        })
    }, unheard.current ? 1000 : 250)
    return () => window.clearTimeout(timer)
  }, [run])

  const asked = useRef(false)
  const start = async () => {
    // A second press before the answer would be a second export.
    if (choices.words === null || asked.current) return
    asked.current = true
    unheard.current = 0
    setProblem('')
    setMissed(false)
    setFile(null)
    try {
      // The folder is tried anew: a disk may have been taken out since the window opened.
      const now = apart ? await savePlace('exports') : null
      if (now) setPlace(now)
      const answer = await api.exportStart({ ids, settings: settingsOf(choices, choices.words), to: now ? 'folder' : 'download', folder: now?.folder })
      setRun(answer.run)
    } catch (error) {
      setProblem(said(error))
      setMissed(true)
    } finally {
      asked.current = false
    }
  }

  const addMark = async (picked: File | undefined) => {
    if (!picked) return
    try {
      const answer = await api.exportMarkAdd(picked.name, picked)
      setMarks(answer.marks)
      changeMark({ kind: 'picture', picture: answer.name })
    } catch (error) {
      setProblem(said(error))
    }
  }
  const dropMark = async () => {
    try {
      const answer = await api.exportMarkDelete(choices.mark.picture)
      setMarks(answer.marks)
      changeMark({ picture: answer.marks[0] ?? '' })
    } catch (error) {
      setProblem(said(error))
    }
  }

  const mark = choices.mark
  const many = ids.length > 1
  const ended = run && run.state !== 'running'

  return (
    <Dialog.Root open onOpenChange={(next) => !next && !running && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          data-keeps-panels
          aria-describedby={undefined}
          // While a preset is being named, Escape ends the naming alone.
          onEscapeKeyDown={(event) => {
            if (naming === null) return
            event.preventDefault()
            setNaming(null)
          }}
          onKeyDown={(event) => {
            const from = event.target as HTMLElement
            // The arrows belong to a field, a slider or a group of choices while it has the focus.
            if (!many || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || from.closest('input, textarea, [role="slider"], [role="radiogroup"], [role="combobox"]')) return
            event.preventDefault()
            step(event.key === 'ArrowLeft' ? -1 : 1)
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[1000px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-card p-4 shadow-lg outline-none"
        >
          <div className="flex items-center gap-2">
            <Dialog.Title className="flex-1 text-md font-bold">{many ? t('Export {0} pictures', ids.length) : t('Export the picture')}</Dialog.Title>
            <Dialog.Close disabled={running} aria-label={t('Close')} className="rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-1 gap-4">
            <div className="flex min-h-[min(380px,40vh)] min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-md bg-[hsl(var(--canvas))] p-2">
              {preview ? (
                <img src={preview.url} alt={t('The picture as it will be exported')} className="max-h-[62vh] min-h-0 max-w-full object-contain" />
              ) : (
                <span className="text-xs text-muted-foreground">{t('Making the preview…')}</span>
              )}
              <div className="flex items-center gap-2 text-2xs text-muted-foreground">
                {many && (
                  <button type="button" aria-label={t('The picture before')} title={t('The picture before (←)')} onClick={() => step(-1)} className={ARROW}>
                    <ChevronLeft className="size-4" aria-hidden />
                  </button>
                )}
                <span className="tabular-nums" data-export-size>
                  {[many && t('{0} of {1}', at + 1, ids.length), preview?.size && t('{0} px', preview.size.replace('x', ' × '))].filter(Boolean).join(' · ')}</span>
                {many && (
                  <button type="button" aria-label={t('The next picture')} title={t('The next picture (→)')} onClick={() => step(1)} className={ARROW}>
                    <ChevronRight className="size-4" aria-hidden />
                  </button>
                )}
              </div>
            </div>
            <div className="scroll-thin flex w-[340px] shrink-0 flex-col gap-4 overflow-y-auto pr-1">
              <Field label={t('Presets')}>
                <div role="group" aria-label={t('Presets')} className="flex flex-wrap gap-1.5">
                  {READY.map((one) => (
                    <button key={one.name} type="button" title={one.hint} onClick={() => { change(one.of(choices)); setPromised(!!one.marked) }} className={PRESET}>
                      {one.name}</button>
                  ))}
                  {presets.map((one) => (
                    <span key={one.name} className="flex">
                      <button type="button" title={t('Your preset')} onClick={() => { setChoices(known(one.choices)); setPromised(false) }} className={cn(PRESET, 'rounded-r-none')}>
                        {one.name}</button>
                      <button type="button" aria-label={t('Delete the preset {0}', one.name)} title={t('Delete the preset {0}', one.name)} onClick={() => keepPresets(presets.filter((other) => other !== one))} className={cn(PRESET, '-ml-px rounded-l-none px-1')}>
                        <X className="size-3" aria-hidden />
                      </button>
                    </span>
                  ))}
                  {naming === null ? (
                    <button type="button" onClick={() => setNaming('')} className={cn(PRESET, 'border-dashed text-muted-foreground')} title={t('Keep the choices of this window under a name')}>
                      {t('Save…')}</button>
                  ) : (
                    <Input
                      autoFocus
                      value={naming}
                      maxLength={40}
                      placeholder={t('Name of the preset')}
                      aria-label={t('Name of the preset')}
                      onChange={(event) => setNaming(event.target.value)}
                      onBlur={keepPreset}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') keepPreset()
                      }}
                      className="h-7 text-xs"
                    />
                  )}
                </div>
                {promised && (
                  <p role="status" className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    {mark.kind === 'none' ? (
                      <>
                        <span className="text-foreground">{t('You have no watermark yet: it is exported without one.')}</span>
                        <Button variant="outline" size="sm" onClick={() => {
                          changeMark({ kind: 'text' })
                          requestAnimationFrame(() => {
                            markPart.current?.scrollIntoView({ block: 'nearest' })
                            markPart.current?.querySelector<HTMLInputElement>('input')?.focus()
                          })
                        }}>{t('Set it up')}</Button>
                      </>
                    ) : (mark.kind === 'text' ? mark.text.trim() : mark.picture) ? (
                      <span className="min-w-0 [overflow-wrap:anywhere]">{t('Watermark: {0}', mark.kind === 'text' ? `“${mark.text.trim()}”` : mark.picture)}</span>
                    ) : null}
                  </p>
                )}
              </Field>
              <PanelSection title={t('Format')}>
                <ToggleGroup
                  value={choices.format}
                  onValueChange={(format) => change({ format })}
                  items={[
                    { value: 'png', label: 'PNG', hint: t('No loss, the largest files; keeps transparency') },
                    { value: 'jpeg', label: 'JPEG', hint: t('Small files for the web; transparent areas turn white') },
                    { value: 'webp', label: 'WebP', hint: t('Smaller than JPEG at the same look; keeps transparency') },
                  ]}
                />
                {choices.format === 'webp' && <SwitchField label={t('Lossless')} hint={t('Every pixel as it is, a larger file')} checked={choices.lossless} onChange={(lossless) => change({ lossless })} />}
                {(choices.format === 'jpeg' || (choices.format === 'webp' && !choices.lossless)) && (
                  <SliderField label={t('Quality')} value={choices.quality} min={60} max={100} step={1} onChange={(quality) => change({ quality })} />
                )}
              </PanelSection>
              <PanelSection>
                <SwitchField label={t('Smaller')} hint={t('Pictures are never made larger')} checked={choices.long_side !== null} onChange={(on) => change({ long_side: on ? 2048 : null })} />
                {choices.long_side !== null && (
                  <SliderField label={t('Long side')} value={choices.long_side} min={512} max={8192} step={64} format={(value) => t('{0} px', value)} onChange={(long_side) => change({ long_side })} />
                )}
              </PanelSection>
              <PanelSection title={t('Generation settings')}>
                <p className="text-2xs leading-snug text-muted-foreground">{t('The prompt, seed and model can go with the file, as A1111 writes them, for others to read back.')}</p>
                <div role="radiogroup" aria-label={t('Generation settings')} aria-required className="flex flex-col gap-1">
                  {[true, false].map((keep) => (
                    <button
                      key={String(keep)}
                      type="button"
                      role="radio"
                      aria-checked={choices.words === keep}
                      onClick={() => change({ words: keep })}
                      className="flex h-7 items-center gap-2 rounded text-left text-sm outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                    >
                      <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border', choices.words === keep ? 'border-chosen' : choices.words === null ? 'border-warning' : 'border-foreground/50')}>
                        {choices.words === keep && <span className="size-2 rounded-full bg-chosen" />}
                      </span>
                      {keep ? t('Keep the prompt and settings') : t('Remove them')}</button>
                  ))}
                </div>
              </PanelSection>
              <div ref={markPart}>
              <PanelSection title={t('Watermark')}>
                <ToggleGroup
                  value={mark.kind}
                  onValueChange={(kind) => changeMark({ kind, picture: kind === 'picture' && !mark.picture ? (marks[0] ?? '') : mark.picture })}
                  items={[
                    { value: 'none', label: t('None') },
                    { value: 'text', label: t('Text') },
                    { value: 'picture', label: t('Picture') },
                  ]}
                />
                {mark.kind === 'text' && (
                  <>
                    <Input value={mark.text} onChange={(event) => changeMark({ text: event.target.value.replace(/[\r\n]/g, ' ') })} placeholder={t('Your name or site')} aria-label={t('Watermark text')} maxLength={200} />
                    <div className="flex gap-2">
                      <Select label={t('Font')} value={mark.font} onValueChange={(font) => { setInstead(null); changeMark({ font }) }} options={fonts} className="min-w-0 flex-1" />
                      <input type="color" aria-label={t('Colour')} value={mark.colour} onChange={(event) => changeMark({ colour: event.target.value })} className="h-8 w-10 shrink-0 cursor-pointer rounded-md border border-input bg-transparent" />
                    </div>
                    {lacking[mark.font] ? (
                      <p role="alert" className="text-xs text-destructive">{t('{0} has no characters for “{1}”. They will appear as empty boxes.', mark.font, lacking[mark.font])}</p>
                    ) : instead && instead.now === mark.font && markText ? (
                      <p role="status" className="text-xs text-muted-foreground">{t('{0} has no characters for “{1}”. {2} is used instead.', instead.was, instead.letters, instead.now)}</p>
                    ) : null}
                    <Field label={t('Edge')}>
                      <ToggleGroup
                        value={mark.edge}
                        onValueChange={(edge) => changeMark({ edge })}
                        items={[
                          { value: 'none', label: t('None') },
                          { value: 'outline', label: t('Outline'), hint: t('Readable on light and dark') },
                          { value: 'shadow', label: t('Shadow') },
                        ]}
                      />
                    </Field>
                  </>
                )}
                {mark.kind === 'picture' && (
                  <div className="flex items-center gap-2">
                    {marks.length > 0 && <Select label={t('Watermark picture')} value={mark.picture} onValueChange={(picture) => changeMark({ picture })} options={marks} className="min-w-0 flex-1" />}
                    <Button variant="outline" size="sm" onClick={() => file.current?.click()}>
                      {t('Add a picture…')}</Button>
                    {mark.picture && (
                      <button type="button" className={QUIET_LINK} onClick={() => void dropMark()}>
                        {t('Let go')}</button>
                    )}
                    <input ref={file} type="file" accept="image/png,image/webp,image/jpeg" hidden onChange={(event) => {
                      const picked = event.target.files?.[0]
                      event.target.value = ''
                      void addMark(picked)
                    }} />
                  </div>
                )}
                {mark.kind !== 'none' && (
                  <>
                    <div role="radiogroup" aria-label={t('Place')} className="grid w-[96px] grid-cols-3 gap-1">
                      {PLACES.map((place) => (
                        <button
                          key={place}
                          type="button"
                          role="radio"
                          aria-checked={mark.place === place}
                          aria-label={PLACE_NAMES[place]}
                          title={PLACE_NAMES[place]}
                          onClick={() => changeMark({ place })}
                          className={cn('size-[28px] rounded-[4px] border outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', mark.place === place ? 'border-chosen bg-chosen' : 'border-input hover:bg-accent')}
                        />
                      ))}
                    </div>
                    <SliderField label={t('Size')} hint={t('Its height, as a share of the short side')} value={mark.size} min={1} max={50} step={1} format={(value) => `${value} %`} onChange={(size) => changeMark({ size })} />
                    <SliderField label={t('Margin')} value={mark.margin} min={0} max={25} step={0.5} format={(value) => `${value} %`} onChange={(margin) => changeMark({ margin })} />
                    <SliderField label={t('Opacity')} value={mark.opacity} min={0} max={100} step={1} format={(value) => `${value} %`} onChange={(opacity) => changeMark({ opacity })} />
                  </>
                )}
              </PanelSection>
              </div>
              <section className="flex flex-col gap-2">
                <Field label={t('File names')} hint={t('Words and the variables under the field; a name used already gets -2, -3')}>
                  <Input value={choices.names} onChange={(event) => change({ names: event.target.value })} aria-label={t('File names')} maxLength={120} />
                </Field>
                <div role="group" aria-label={t('Variables')} className="flex flex-wrap gap-1">
                  {VARIABLES.map(([variable, what]) => (
                    <button key={variable} type="button" title={what} onClick={() => change({ names: `${choices.names}${choices.names && !/[_\-. ]$/.test(choices.names) ? '_' : ''}${variable}`.slice(0, 120) })} className={cn(SMALL_OUTLINE, 'px-1.5 text-2xs text-muted-foreground')}>
                      {variable}</button>
                  ))}
                </div>
                {names && names.names.length > 0 && (
                  <p className="break-all text-2xs text-muted-foreground" data-export-names>
                    <span className="text-foreground">{names.names[Math.min(at, names.names.length - 1)]}</span>
                    {names.numbered > 0 && ` · ${t('{0} {0|file|files} numbered: the name is taken', names.numbered)}`}
                  </p>
                )}
                {many && place && (
                  <ToggleGroup
                    value={choices.many}
                    onValueChange={(many) => change({ many })}
                    items={[
                      { value: 'zip', label: t('ZIP archive') },
                      { value: 'files', label: t('Separate files') },
                    ]}
                  />
                )}
                {place && (
                  <p data-export-place className="text-2xs leading-snug text-muted-foreground [overflow-wrap:anywhere]" title={t('Chosen in Settings, Storage')}>
                    {place.lost && <span className="block text-warning">{lostWords(place.lost)}</span>}
                    {t('Saved to {0}', place.folder)}
                  </p>
                )}
              </section>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1 text-xs" role="status">
              {problem ? (
                <span className="text-destructive">{problem}</span>
              ) : running ? (
                <span className="text-muted-foreground">{t('Exporting {0} of {1}…', run.done + 1 > run.total ? run.total : run.done + 1, run.total)}</span>
              ) : ended && run.state === 'done' ? (
                <span className="text-muted-foreground">
                  {run.file && run.unread ? (written ? savedWords([written]) : t('{0} of {1} pictures are ready.', run.names.length, run.total)) : run.folder ? t('{0} {0|file|files} written into {1}.', run.names.length, run.folder) : written ? savedWords([written]) : t('{0} {0|file|files} exported.', run.names.length)}
                  {run.words_left_out > 0 && ' ' + t('{0} {0|picture|pictures} kept no settings: too long for a JPEG.', run.words_left_out)}
                  {!!run.unread && <span className="text-destructive"> {t('{0} {0|picture|pictures} could not be read and {0|was|were} left out.', run.unread)}</span>}
                  {!!run.unread && !!run.missing?.length && (
                    <span data-export-missing className="scroll-thin block max-h-16 overflow-y-auto text-foreground [overflow-wrap:anywhere]">
                      {run.missing.join(', ')}{run.unread > run.missing.length && ` ${t('and {0} more', run.unread - run.missing.length)}`}
                    </span>
                  )}
                </span>
              ) : ended && run.state === 'cancelled' ? (
                <span className="text-muted-foreground">{run.folder ? t('Stopped: {0} written.', run.names.length) : t('Stopped: nothing was written.')}</span>
              ) : ended && run.state === 'failed' ? (
                <span className="text-destructive">{run.why}</span>
              ) : choices.words === null ? (
                <span className="text-muted-foreground">{t('Say whether the generation settings go with the pictures.')}</span>
              ) : null}
            </div>
            {ended && run.state === 'done' && run.folder && (
              <Button variant="outline" className="h-9" onClick={() => void api.exportShow(run.id).catch((error) => useStore.setState({ error: said(error) }))}>
                {t('Show the folder')}</Button>
            )}
            {ended && run.state === 'done' && written && (
              <Button variant="outline" className="h-9" onClick={() => showSaved(written)}>
                {t('Show in folder')}</Button>
            )}
            {ended && run.state === 'done' && run.file && !!run.unread && !written && (
              <Button variant="outline" className="h-9" onClick={() => saveFile(api.exportFileUrl(run.id), run.file_name)}>
                {t('Save the other {0}', run.names.length)}</Button>
            )}
            {running ? (
              <Button variant="outline" className="h-9" onClick={() => void api.exportCancel(run.id).catch(() => undefined)}>
                {t('Stop')}</Button>
            ) : (
              <Button className={cn('h-9', DISABLED)} disabled={choices.words === null || (!!problem && !missed && !(many && unseen) && run?.state !== 'failed')} onClick={() => void start()}>
                {many ? t('Export {0}', ids.length) : t('Export')}</Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
