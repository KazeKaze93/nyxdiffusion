import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Dialog } from 'radix-ui'
import { Check } from 'lucide-react'

import { api, type PipelineSteps } from '@/api'
import { Message } from '@/components/Shell'
import { Button, FOCUS } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { atWork, canCopyTo, FORMATS, openFinishPanel, runOf, startRun, stepsNow, summary, usePipelines, usePlan, type PipelineWindow } from '@/lib/pipelines'
import { ownSeed } from '@/lib/captions'
import { newestOf } from '@/lib/saving'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Picture } from '@/types'

const close = () => usePipelines.setState({ window: null })

function Window({ title, wide, children, foot }: { title: string; wide?: boolean; children: ReactNode; foot: ReactNode }) {
  // What was said before is not about this window.
  useEffect(() => useStore.setState({ error: '' }), [])
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content data-keeps-panels aria-describedby={undefined} className={cn('fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-48px)] max-w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-card shadow-lg outline-none', wide ? 'w-[760px]' : 'w-[460px]')}>
          <Dialog.Title className="shrink-0 px-4 pb-2 pt-3 text-md font-bold">{title}</Dialog.Title>
          {children}
          <div className="relative flex shrink-0 flex-col gap-3 border-t px-4 py-3">
            <Message />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="h-9" onClick={close}>{t('Cancel')}</Button>
              {foot}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

// ---------------------------------------------------------------- again on these files

/** What is another one in the steps of now, each with what it was. */
function changed(was: PipelineSteps, now: PipelineSteps): [string, string, string][] {
  const on = (yes: boolean) => (yes ? t('on') : t('off'))
  const rows: [string, string, string][] = []
  const add = (what: string, a: string, b: string) => a !== b && rows.push([what, a, b])
  const text = (value: unknown) => JSON.stringify(value ?? null)
  add(t('Hires fix'), on(was.hires.on), on(now.hires.on))
  if (was.hires.on && now.hires.on) {
    const [a, b] = [was.hires.how, now.hires.how]
    add(t('Upscale by'), String(a.scale), String(b.scale))
    add(t('Denoising strength'), String(a.denoise), String(b.denoise))
    add(t('Upscaler'), a.upscaler || t('None'), b.upscaler || t('None'))
    add('ADetailer', on(a.detail), on(b.detail))
    if (rows.length === 0 && text(a) !== text(b)) rows.push([t('Hires fix'), t('of that time'), t('changed')])
  }
  add(t('Adjust preset'), was.adjust.on ? was.adjust.look : t('None'), now.adjust.on ? now.adjust.look : t('None'))
  if (was.adjust.on && now.adjust.on && was.adjust.look === now.adjust.look && text(was.adjust.stack) !== text(now.adjust.stack)) rows.push([t('Preset {0}', was.adjust.look), t('of that time'), t('changed')])
  add(t('Export'), on(was.export.on), on(now.export.on))
  if (was.export.on && now.export.on) {
    const [a, b] = [was.export.settings, now.export.settings]
    const side = (side: number | null) => (side ? `${side} px` : t('full size'))
    add(t('Format'), FORMATS[a.format], FORMATS[b.format])
    add(t('Quality'), String(a.quality), String(b.quality))
    add(t('Long side'), side(a.long_side), side(b.long_side))
    add(t('Folder'), was.export.folder, now.export.folder)
  }
  return rows
}

function AgainWindow({ sheet: id }: { sheet: string }) {
  const sheet = useStore((state) => state.sheets.find((one) => one.id === id))
  const run = usePipelines((state) => runOf(state.told, id))
  const [now, setNow] = useState(true)
  const [starting, setStarting] = useState(false)
  const ready = (run?.items ?? []).filter((item) => item.state === 'ready' && sheet?.pictures.some((picture) => picture.id === item.id))
  const was = run?.sets[ready[ready.length - 1]?.set ?? 0]
  const ids = ready.map((item) => item.id)
  const ask = (steps: PipelineSteps | undefined) => (steps && ids.length ? { sheet: id, ids, steps, again: true } : null)
  const present = useMemo(stepsNow, [])
  // Both, so that what differs is told from the steps as the server cleans them.
  const [ofNow, ofThen] = [usePlan(ask(present)), usePlan(ask(was))]
  const { plan, fresh } = now ? ofNow : ofThen
  const rows = was && ofNow.plan ? changed(was, ofNow.plan.steps) : null
  const why = !ids.length ? t('There is nothing ready to make again.') : atWork(run) ? t('This batch is being finished. Wait for it or stop it first.') : plan?.stop ? plan.why : null
  const go = async () => {
    if (!was || !fresh || why || starting) return
    setStarting(true)
    const begun = await startRun({ sheet: id, ids, steps: now ? present : was, name: now ? '' : (run?.name ?? ''), again: true })
    setStarting(false)
    if (!begun) return
    close()
    openFinishPanel(id, false)
  }
  const used = now ? ofNow.plan?.steps : was
  return (
    <Window title={t('Again on these files')} foot={<Button data-again-go className="h-9" busy={starting} disabled={!!why || !fresh} onClick={() => void go()}>{t('Make {0} again', ids.length)}</Button>}>
      <div className="scroll-thin flex min-h-0 flex-col gap-3 overflow-y-auto px-4 pb-3">
        <div className="flex flex-wrap gap-1.5">{ids.map((one) => <img key={one} src={api.imageUrl(one, 'thumb')} alt="" className="h-[58px] w-10 rounded-md object-cover" />)}</div>
        <div role="radiogroup" aria-label={t('Settings')} className="flex flex-col gap-1">
          {[true, false].map((one) => (
            <label key={String(one)} className="flex min-h-7 cursor-pointer items-center gap-2 text-sm">
              <input type="radio" name="again" checked={now === one} onChange={() => setNow(one)} />
              {one ? t('With the settings as they are now') : t('With the settings of that time')}
            </label>
          ))}
        </div>
        <div data-changed className="flex flex-col gap-1 text-xs">
          <span className="font-semibold">{t('Changed since then')}</span>
          {rows && !rows.length && <span className="text-muted-foreground">{t('Nothing: the settings are the same.')}</span>}
          {rows?.map(([what, a, b]) => (
            <span key={what} className="flex gap-2">
              <span className="min-w-0 flex-1 text-muted-foreground">{what}</span>
              <span className="text-right tabular-nums [overflow-wrap:anywhere]">{a} → {b}</span>
            </span>
          ))}
        </div>
        {used && <p className="text-xs leading-snug [overflow-wrap:anywhere]">{summary(used)}</p>}
        <p className="text-xs leading-snug text-muted-foreground">{t('It begins from the same drafts, with their seeds. What was made before stays.')}</p>
        {!!plan?.files.length && <p data-files className="text-xs leading-snug [overflow-wrap:anywhere]">{t('New files beside the old ones: {0}', plan.files.join(', '))}</p>}
        {why && <p className="text-xs leading-snug text-warning">{why}</p>}
      </div>
    </Window>
  )
}

// ---------------------------------------------------------------- a part of the edits to others

type Part = 'colour' | 'grain'
type Held = { colour: string[]; grain: string[]; left: number }
const STEP_WORDS: Record<string, string> = {
  white_balance: t('White balance'), levels: t('Levels'), haze: t('Haze'), curve: t('Curve'), hsl: t('Colour ranges'), saturation: t('Saturation'),
  split_toning: t('Split toning'), lut: 'LUT', colour_match: t('Colours like a picture'), gradient_map: t('Gradient map'),
}

/** The picture as it stands beside what it would be. */
function After({ from, to, parts }: { from: string; to: Picture; parts: Part[] }) {
  const [src, setSrc] = useState('')
  const version = newestOf(to)
  const words = parts.join()
  useEffect(() => {
    const stop = new AbortController()
    let url = ''
    setSrc('')
    api
      .adjustCopyLook(from, version, words ? (words.split(',') as Part[]) : [])
      .then(({ source, stack }) => api.adjustPreview(source, stack, 768, stop.signal))
      .then(
        (blob) => {
          if (stop.signal.aborted) return
          url = URL.createObjectURL(blob)
          setSrc(url)
        },
        (error) => stop.signal.aborted || useStore.setState({ error: error instanceof Error ? error.message : String(error) }),
      )
    return () => {
      stop.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [from, version, words])
  const shape = { aspectRatio: `${to.width} / ${to.height}` }
  return (
    <div className="grid grid-cols-2 items-start gap-1.5">
      {[api.imageUrl(version, 'full'), src].map((one, at) => (
        <span key={at} className="relative block overflow-hidden rounded-md bg-canvas" style={shape}>
          {one && <img src={one} alt="" data-after={at ? '' : undefined} className="h-full w-full object-contain" />}
          <span className="absolute left-1.5 top-1.5 rounded bg-overlay/70 px-1.5 py-1 text-2xs font-medium leading-none text-on-overlay">{at ? t('After') : t('Now')}</span>
        </span>
      ))}
    </div>
  )
}

function CopyWindow({ id }: { id: string }) {
  const sheet = useStore((state) => state.sheets.find((one) => one.pictures.some((picture) => picture.id === id)))
  const run = usePipelines((state) => runOf(state.told, sheet?.id ?? ''))
  const from = sheet?.pictures.find((picture) => picture.id === id)
  const others = (sheet?.pictures ?? []).filter((picture) => picture.id !== id && canCopyTo(picture, run))
  const [held, setHeld] = useState<Held | null>(null)
  const [off, setOff] = useState<Part[]>([])
  const [to, setTo] = useState(() => others.filter((picture) => picture.picked).map((picture) => picture.id))
  const [last, setLast] = useState('')
  const [busy, setBusy] = useState(false)
  // Of a first try that failed in part too: Undo takes all of it back.
  const made = useRef<string[]>([])
  const version = from ? newestOf(from) : ''
  useEffect(() => {
    if (version) api.adjustHolds(version).then(({ holds }) => setHeld(holds), (error) => useStore.setState({ error: error instanceof Error ? error.message : String(error) }))
  }, [version])
  if (!from) return null
  const parts = (['colour', 'grain'] as const).filter((part) => held?.[part].length && !off.includes(part))
  const chosen = others.filter((picture) => to.includes(picture.id))
  const shown = chosen.find((picture) => picture.id === last) ?? chosen[0] ?? others[0]
  const names = { colour: t('Colour'), grain: t('Grain') }
  const row = (part: Part, note: string) => {
    const there = !!held?.[part].length
    return (
      <label className={cn('flex items-start gap-2 text-sm', !there && 'text-disabled-foreground')}>
        <input type="checkbox" className="mt-1" disabled={!there} checked={parts.includes(part)} onChange={(event) => setOff(event.target.checked ? off.filter((one) => one !== part) : [...off, part])} />
        <span className="min-w-0">
          <span className="block">{names[part]}</span>
          <span className="block text-xs text-muted-foreground">{there ? note : t('This picture has none.')}</span>
        </span>
      </label>
    )
  }
  const go = async () => {
    if (busy || !chosen.length || !parts.length) return
    setBusy(true)
    let [done, trouble] = [0, '']
    // One after the other: each is made at its full size.
    for (const picture of chosen) {
      try {
        const { version: fresh } = await api.adjustCopy(version, newestOf(picture), parts)
        if (fresh) made.current.push(fresh)
        done += 1
      } catch (error) {
        trouble = error instanceof Error ? error.message : String(error)
      }
    }
    await useStore.getState().readAgain().catch(() => undefined)
    setBusy(false)
    // Pressed again, those that got it stay as they are.
    if (trouble) return useStore.setState({ error: done ? t('Copied to {0} of {1}. {2}', done, chosen.length, trouble) : trouble })
    close()
    const notice = t('Copied to {0} {0|picture|pictures}: {1}.', done, parts.map((part) => names[part]).join(', '))
    const versions = made.current
    const undo = async () => {
      try {
        const { left } = await api.adjustCopyUndo(versions)
        await useStore.getState().readAgain()
        useStore.setState({ error: '', notice: left ? t('Not taken back: {0}. There is a newer version by now.', left) : t('The edits are taken back.'), noticeUndo: null })
      } catch (error) {
        useStore.setState({ error: error instanceof Error ? error.message : String(error) })
      }
    }
    useStore.setState({ error: '', notice, noticeUndo: versions.length ? { notice, label: t('Undo'), run: () => void undo() } : null })
  }
  return (
    <Window wide title={t('Copy edits to others')} foot={<Button data-copy-go className="h-9" busy={busy} disabled={!chosen.length || !parts.length} onClick={() => void go()}>{t('Copy to {0} {0|picture|pictures}', chosen.length)}</Button>}>
      <div className="scroll-thin flex min-h-0 gap-5 overflow-y-auto px-4 pb-3">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div data-parts className="flex flex-col gap-2">
            <span className="text-xs font-semibold">{t('What to copy')}</span>
            {row('colour', (held?.colour ?? []).map((op) => STEP_WORDS[op] ?? op).join(', '))}
            {row('grain', t('Its strength and size'))}
            {held && held.left > 0 && <p className="text-xs leading-snug text-muted-foreground">{t('Masks, strokes, the crop and other steps stay with their own picture.')}</p>}
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold">{t('To which')}</span>
            {!others.length && <p className="text-xs text-muted-foreground">{t('There are no other pictures in this batch.')}</p>}
            <div data-others className="flex flex-wrap gap-1.5">
              {others.map((picture) => {
                const on = to.includes(picture.id)
                return (
                  <button
                    key={picture.id}
                    type="button"
                    aria-pressed={on}
                    aria-label={t('Seed {0}', String(ownSeed(picture.params) ?? ''))}
                    onClick={() => {
                      setTo(on ? to.filter((one) => one !== picture.id) : [...to, picture.id])
                      setLast(picture.id)
                    }}
                    className={cn('relative h-[64px] w-[50px] overflow-hidden rounded-md', FOCUS, on && 'ring-2 ring-chosen')}
                  >
                    <img src={api.imageUrl(newestOf(picture), 'thumb')} alt="" className="h-full w-full object-cover" />
                    {on && (
                      <span className="absolute left-1 top-1 flex size-4 items-center justify-center rounded-full bg-chosen text-chosen-foreground">
                        <Check className="size-2.5" strokeWidth={3} aria-hidden />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
            <p className="text-xs leading-snug text-muted-foreground">{t('Each gets a new version, over what it has of its own. No model pass.')}</p>
          </div>
        </div>
        {shown && (
          <div className="flex w-[48%] shrink-0 flex-col gap-1.5">
            <After from={version} to={shown} parts={parts} />
            <p className="text-xs leading-snug text-muted-foreground">{t('In a picture with other light this colour may not fit: look here first.')}</p>
          </div>
        )}
      </div>
    </Window>
  )
}

export function PipelineWindows() {
  const open: PipelineWindow | null = usePipelines((state) => state.window)
  if (!open) return null
  return open.kind === 'again' ? <AgainWindow key={open.sheet} sheet={open.sheet} /> : <CopyWindow key={open.id} id={open.id} />
}
