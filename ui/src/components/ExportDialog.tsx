import { useEffect, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { X } from 'lucide-react'

import { api, type ExportRun } from '@/api'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, SliderField, SwitchField, ToggleGroup } from '@/components/ui/controls'
import { DISABLED } from '@/components/Shell'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

/* Export (ROADMAP 6c, iteration 27; the server's export.rs): pictures written out as PNG, JPEG
 * or WebP, smaller when asked, their generation settings kept or taken off, a watermark stamped
 * on, to a download (one file, or a zip of many) or into a folder of this computer. The choices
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
  to: 'download' | 'folder'
  folder: string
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
  to: 'download',
  folder: '',
}

function stored(): ExportChoices {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) ?? 'null')
    if (kept && typeof kept === 'object') return { ...FIRST, ...kept, mark: { ...FIRST.mark, ...(kept.mark ?? {}) } }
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

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const QUIET = 'text-[11px] text-muted-foreground underline-offset-2 hover:underline'

export function ExportDialog({ ids, label, hint, row, onDone }: { ids: string[]; label: string; hint: string; row: string; onDone?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title={hint} className={row} disabled={ids.length === 0}>
        {label}</button>
      {open && (
        <Exporting
          ids={ids}
          close={() => {
            setOpen(false)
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
  const [marks, setMarks] = useState<string[]>([])
  const [preview, setPreview] = useState<{ url: string; size: string } | null>(null)
  const [problem, setProblem] = useState('')
  const [run, setRun] = useState<ExportRun | null>(null)
  const file = useRef<HTMLInputElement | null>(null)

  const change = (next: Partial<ExportChoices>) => setChoices((was) => ({ ...was, ...next }))
  const changeMark = (next: Partial<ExportChoices['mark']>) => setChoices((was) => ({ ...was, mark: { ...was.mark, ...next } }))

  useEffect(() => {
    window.localStorage.setItem(KEY, JSON.stringify(choices))
  }, [choices])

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

  // The first picture as it would be exported, made anew a moment after a change.
  const wired = JSON.stringify(settingsOf(choices, false))
  useEffect(() => {
    const control = new AbortController()
    const timer = window.setTimeout(() => {
      api
        .exportPreview(ids[0], JSON.parse(wired), control.signal)
        .then(({ blob, size }) => {
          setProblem('')
          setPreview((was) => {
            if (was) URL.revokeObjectURL(was.url)
            return { url: URL.createObjectURL(blob), size }
          })
        })
        .catch((error) => !control.signal.aborted && setProblem(said(error)))
    }, 250)
    return () => {
      window.clearTimeout(timer)
      control.abort()
    }
  }, [wired, ids])
  useEffect(() => () => setPreview((was) => (was && URL.revokeObjectURL(was.url), null)), [])

  // An export as it goes, asked after each moment until it ends.
  const running = run?.state === 'running'
  useEffect(() => {
    if (!run || run.state !== 'running') return
    const timer = window.setTimeout(() => {
      api
        .exportRun(run.id)
        .then((answer) => {
          setRun(answer.run)
          if (answer.run.state === 'done' && answer.run.file) {
            const link = document.createElement('a')
            link.href = api.exportFileUrl(answer.run.id)
            link.download = answer.run.file_name
            link.click()
          }
        })
        .catch((error) => setProblem(said(error)))
    }, 250)
    return () => window.clearTimeout(timer)
  }, [run])

  const start = async () => {
    if (choices.words === null) return
    setProblem('')
    try {
      const answer = await api.exportStart({ ids, settings: settingsOf(choices, choices.words), to: choices.to, folder: choices.to === 'folder' ? choices.folder : undefined })
      setRun(answer.run)
    } catch (error) {
      setProblem(said(error))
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
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[1000px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-card p-4 shadow-lg outline-none"
        >
          <div className="flex items-center gap-2">
            <Dialog.Title className="flex-1 text-[15px] font-bold">{many ? t('Export {0} pictures', ids.length) : t('Export the picture')}</Dialog.Title>
            <Dialog.Close disabled={running} aria-label={t('Close')} className="rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60">
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-1 gap-4">
            <div className="flex min-h-[380px] min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-md bg-[hsl(var(--canvas))] p-2">
              {preview ? (
                <img src={preview.url} alt={t('The picture as it will be exported')} className="max-h-[62vh] max-w-full object-contain" />
              ) : (
                <span className="text-xs text-muted-foreground">{t('Making the preview…')}</span>
              )}
              {preview?.size && (
                <span className="text-[11px] text-muted-foreground" data-export-size>
                  {many ? t('The first of them: {0} px', preview.size.replace('x', ' × ')) : t('{0} px', preview.size.replace('x', ' × '))}</span>
              )}
            </div>
            <div className="scroll-thin flex w-[340px] shrink-0 flex-col gap-4 overflow-y-auto pr-1">
              <section className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold">{t('Format')}</h3>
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
              </section>
              <section className="flex flex-col gap-2">
                <SwitchField label={t('Smaller')} hint={t('Pictures are never made larger')} checked={choices.long_side !== null} onChange={(on) => change({ long_side: on ? 2048 : null })} />
                {choices.long_side !== null && (
                  <SliderField label={t('Long side')} value={choices.long_side} min={512} max={8192} step={64} format={(value) => t('{0} px', value)} onChange={(long_side) => change({ long_side })} />
                )}
              </section>
              <section className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold">{t('Generation settings')}</h3>
                <p className="text-[11px] leading-snug text-muted-foreground">{t('The prompt, seed and model can go with the file, as A1111 writes them, for others to read back.')}</p>
                <div role="radiogroup" aria-label={t('Generation settings')} className="flex gap-1.5">
                  {[true, false].map((keep) => (
                    <button
                      key={String(keep)}
                      type="button"
                      role="radio"
                      aria-checked={choices.words === keep}
                      onClick={() => change({ words: keep })}
                      className={cn('h-8 flex-1 rounded-md border text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60', choices.words === keep ? 'border-primary bg-accent font-semibold' : 'border-input text-muted-foreground hover:text-foreground')}
                    >
                      {keep ? t('Keep them') : t('Remove them')}</button>
                  ))}
                </div>
              </section>
              <section className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold">{t('Watermark')}</h3>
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
                      <Select label={t('Font')} value={mark.font} onValueChange={(font) => changeMark({ font })} options={fonts} className="min-w-0 flex-1" />
                      <input type="color" aria-label={t('Colour')} value={mark.colour} onChange={(event) => changeMark({ colour: event.target.value })} className="h-8 w-10 shrink-0 cursor-pointer rounded-md border border-input bg-transparent" />
                    </div>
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
                      <button type="button" className={QUIET} onClick={() => void dropMark()}>
                        {t('Let go')}</button>
                    )}
                    <input ref={file} type="file" accept="image/png,image/webp,image/jpeg" hidden onChange={(event) => void addMark(event.target.files?.[0])} />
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
                          className={cn('size-[28px] rounded-[4px] border outline-none focus-visible:ring-2 focus-visible:ring-ring/60', mark.place === place ? 'border-primary bg-primary' : 'border-input hover:bg-accent')}
                        />
                      ))}
                    </div>
                    <SliderField label={t('Size')} hint={t('Its height, as a share of the short side')} value={mark.size} min={1} max={50} step={1} format={(value) => `${value} %`} onChange={(size) => changeMark({ size })} />
                    <SliderField label={t('Margin')} value={mark.margin} min={0} max={25} step={0.5} format={(value) => `${value} %`} onChange={(margin) => changeMark({ margin })} />
                    <SliderField label={t('Opacity')} value={mark.opacity} min={0} max={100} step={1} format={(value) => `${value} %`} onChange={(opacity) => changeMark({ opacity })} />
                  </>
                )}
              </section>
              <section className="flex flex-col gap-2">
                <Field label={t('File names')} hint={t('{seed}, {id}, {n} (1, 2, 3…) and {date}; a name used already gets -2, -3')}>
                  <Input value={choices.names} onChange={(event) => change({ names: event.target.value })} aria-label={t('File names')} maxLength={120} />
                </Field>
                <ToggleGroup
                  value={choices.to}
                  onValueChange={(to) => change({ to })}
                  items={[
                    { value: 'download', label: many ? t('Download a zip') : t('Download') },
                    { value: 'folder', label: t('Into a folder') },
                  ]}
                />
                {choices.to === 'folder' && (
                  <Input value={choices.folder} onChange={(event) => change({ folder: event.target.value })} placeholder={t('The library’s exports folder of today')} aria-label={t('Folder')} />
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
                  {run.folder ? t('{0} {0|file|files} written into {1}.', run.names.length, run.folder) : t('{0} {0|file|files} exported.', run.names.length)}
                  {run.words_left_out > 0 && ' ' + t('{0} {0|picture|pictures} kept no settings: too long for a JPEG.', run.words_left_out)}
                </span>
              ) : ended && run.state === 'cancelled' ? (
                <span className="text-muted-foreground">{t('Stopped: {0} written.', run.done)}</span>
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
            {running ? (
              <Button variant="outline" className="h-9" onClick={() => void api.exportCancel(run.id).catch(() => undefined)}>
                {t('Stop')}</Button>
            ) : (
              <Button className={cn('h-9', DISABLED)} disabled={choices.words === null || !!problem} onClick={() => void start()}>
                {many ? t('Export {0}', ids.length) : t('Export')}</Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
