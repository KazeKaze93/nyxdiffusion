import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

import { api, type PipelineSteps, type RunPlan } from '@/api'
import { ListDetail } from '@/components/Hint'
import { Button, FOCUS } from '@/components/ui/button'
import { Input, Select, SliderField, Switch, SwitchField, ToggleGroup } from '@/components/ui/controls'
import { FolderField } from '@/components/ui/folder'
import { NumberStepper } from '@/components/ui/number'
import { t } from '@/lib/i18n'
import { detailerName } from '@/lib/loras'
import { FORMATS, setHires, setSteps, stepsNow, usePipelines } from '@/lib/pipelines'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { DetailStep, FinishHow } from '@/types'

type StepId = 'hires' | 'adjust' | 'export'

/** One step: its switch, what it does in a line, and its settings when it is open. */
function StepBox({ id, number, name, on, off, turn, note, open, toggle, children }: {
  id: StepId
  number: number
  name: string
  on: boolean
  off?: boolean
  turn: (on: boolean) => void
  note: string
  open: boolean
  toggle: () => void
  children: ReactNode
}) {
  const place = useRef<HTMLElement>(null)
  useEffect(() => {
    if (open) place.current?.scrollIntoView({ block: 'nearest' })
  }, [open])
  return (
    <section ref={place} data-step={id} className="border-b border-divider py-1.5 last:border-0">
      <div className="flex items-center gap-2">
        <button type="button" aria-expanded={open} onClick={toggle} className={cn('flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left hover:bg-accent/60', FOCUS)}>
          <ChevronRight aria-hidden className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
          <span className="min-w-0 flex-1">
            <span className={cn('block text-sm font-medium', !on && 'text-muted-foreground')}>
              {number}. {name}
            </span>
            <span className="block truncate text-xs text-muted-foreground" title={on ? note : undefined}>{on ? note : t('left out')}</span>
          </span>
        </button>
        <Switch aria-label={name} checked={on} disabled={off} onCheckedChange={turn} />
      </div>
      {open && <div className={cn('flex flex-col gap-3 pb-2 pl-7 pr-1 pt-2', !on && 'opacity-60')}>{children}</div>}
    </section>
  )
}

const Small = ({ label, children }: { label: string; children: ReactNode }) => (
  <span className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
    {label}
    {children}
  </span>
)

/** What stands in the way of a step, under it. */
const Trouble = ({ children }: { children: ReactNode }) => (
  <div role="alert" className="flex flex-col items-start gap-1.5 border-b border-divider py-2 pl-8 pr-1 text-xs leading-snug text-warning [overflow-wrap:anywhere]">{children}</div>
)

/** The settings of Hires fix for the pipeline alone: those of the button in the tray stay as they are. */
function HiresFields({ how }: { how: FinishHow }) {
  const upscalers = useStore((state) => state.options?.upscalers ?? [])
  const detail = useStore((state) => state.options?.detail ?? [])
  const said = useStore((state) => state.options?.descriptions)
  const only = !!how.enlarge_only
  const stepOf = (name: string): DetailStep => {
    const start = detail.find((step) => step.name === name)
    const mine = how.steps?.[name] ?? {}
    return { on: mine.on ?? true, confidence: mine.confidence ?? start?.confidence ?? 0.5, strength: mine.strength ?? start?.strength ?? 0.3 }
  }
  return (
    <>
      {upscalers.length > 0 && (
        <Small label={t('Upscaler')}>
          <Select small label={t('Upscaler')} className="text-foreground" value={how.upscaler} placeholder={t("The engine's own")} options={upscalers} onValueChange={(upscaler) => setHires({ upscaler })} detail={(name) => <ListDetail entry={said?.upscalers[name]} />} />
        </Small>
      )}
      <div className="flex gap-3">
        <Small label={t('Upscale by')}>
          <NumberStepper small label={t('Upscale by')} min={1} max={4} step={0.25} value={how.scale} onChange={(scale) => setHires({ scale })} className="text-foreground" />
        </Small>
        <Small label={t('Denoising strength')}>
          <NumberStepper small label={t('Denoising strength')} disabled={only} min={0.05} max={1} step={0.05} value={how.denoise} onChange={(denoise) => setHires({ denoise })} className="text-foreground" />
        </Small>
      </div>
      <Small label={t('Hires steps (empty: by the strength)')}>
        <NumberStepper small label={t('Hires steps (empty: by the strength)')} disabled={only} min={0} max={150} start={20} value={how.hires_steps || undefined} placeholder={t('by the strength')} onClear={() => setHires({ hires_steps: 0 })} onChange={(to) => setHires({ hires_steps: Math.round(to) })} className="text-foreground" />
      </Small>
      <SwitchField label={t('Enlarge only')} hint={t('No model pass: it takes seconds.')} checked={only} onChange={(enlarge_only) => setHires({ enlarge_only })} />
      <SwitchField label={t('Tiled Hires fix')} hint={t('For a graphics card short of memory at 2× or more.')} disabled={only} checked={!!how.tiles} onChange={(tiles) => setHires({ tiles })} />
      {detail.length > 0 && <SwitchField label={t('Details')} hint={t('repair parts, face and hands after enlarging')} checked={how.detail} onChange={(on) => setHires({ detail: on })} />}
      {detail.length > 0 && how.detail && (
        <div className="grid grid-cols-[1fr_4.75rem_4.75rem] items-end gap-x-2 gap-y-1.5 text-xs">
          <span className="text-muted-foreground">{t('Step')}</span>
          <span className="break-words text-muted-foreground">{t('Confidence')}</span>
          <span className="break-words text-muted-foreground">{t('Denoising strength')}</span>
          {detail.map((step) => {
            const now = stepOf(step.name)
            const set = (change: Partial<DetailStep>) => setHires({ steps: { ...how.steps, [step.name]: { ...now, ...change } } })
            return [
              <label key={step.name} className="flex h-7 min-w-0 items-center gap-2 text-sm">
                <input type="checkbox" checked={now.on} onChange={(event) => set({ on: event.target.checked })} />
                <span className="truncate" title={detailerName(step.name)}>{detailerName(step.name)}</span>
              </label>,
              ...(['confidence', 'strength'] as const).map((key) => (
                <NumberStepper key={step.name + key} small label={`${detailerName(step.name)}: ${key === 'confidence' ? t('Confidence') : t('Denoising strength')}`} disabled={!now.on} min={step.limits[key][0]} max={step.limits[key][1]} step={0.05} value={now[key]} onChange={(to) => set({ [key]: to })} />
              )),
            ]
          })}
        </div>
      )}
    </>
  )
}

/** The three steps in the order they are done, each with its switch. */
export function Steps({ plan, onCheck }: { plan: RunPlan | null; onCheck: () => void }) {
  const steps = usePipelines((state) => state.steps) ?? stepsNow()
  const detail = useStore((state) => state.options?.detail)
  const [open, setOpen] = useState<StepId | ''>('')
  const [looks, setLooks] = useState<string[] | null>(null)
  useEffect(() => {
    let live = true
    api.looks().then((answer) => live && setLooks(answer.looks.map((look) => look.name)), () => live && setLooks([]))
    return () => {
      live = false
    }
  }, [])
  const { hires, adjust, export: out } = steps
  const put = (change: Partial<PipelineSteps>) => setSteps({ ...steps, ...change })
  const setOut = (change: Partial<PipelineSteps['export']['settings']>) => put({ export: { ...out, settings: { ...out.settings, ...change } } })
  const box = (id: StepId) => ({ id, open: open === id, toggle: () => setOpen(open === id ? '' : id) })
  const how = hires.how
  const parts = (detail ?? []).filter((step) => how.steps?.[step.name]?.on ?? true).map((step) => detailerName(step.name))
  const none = looks?.length === 0
  const { settings } = out
  return (
    <div className="flex flex-col">
      <StepBox
        {...box('hires')}
        number={1}
        name={t('Hires fix')}
        on={hires.on}
        turn={(on) => put({ hires: { ...hires, on } })}
        note={[`×${how.scale}`, how.enlarge_only ? t('enlarge only') : `${t('Denoising strength')} ${how.denoise}`, how.detail && parts.length ? `${t('Details')}: ${parts.join(', ')}` : t('no details')].join(' · ')}
      >
        <HiresFields how={how} />
      </StepBox>
      {hires.on && plan?.stop === 'model' && (
        <Trouble>
          <p>{plan.missing.map(({ name }) => t('{0} is not in the model folders. These pictures were made with it, and Hires fix needs the same one.', name)).join(' ')}</p>
          <Button variant="outline" size="sm" onClick={() => void useStore.getState().reloadOptions().then(onCheck, onCheck)}>{t('Check again')}</Button>
        </Trouble>
      )}
      <StepBox {...box('adjust')} number={2} name={t('Adjust preset')} on={adjust.on} off={none && !adjust.on} turn={(on) => put({ adjust: { on, look: adjust.look || looks?.[0] || '' } })} note={adjust.look || t('Choose a preset')}>
        {none ? (
          <p className="text-xs leading-snug text-muted-foreground">{t('There are no presets yet. Save one in Adjust first.')}</p>
        ) : (
          <>
            <Select small label={t('Preset')} value={adjust.look} placeholder={t('Choose a preset')} options={looks ?? []} renderOption={(one) => one} onValueChange={(look) => put({ adjust: { on: true, look } })} />
            <p className="text-xs leading-snug text-muted-foreground">{t('Colour, light and grain of the preset. What was painted by hand is never in it.')}</p>
          </>
        )}
      </StepBox>
      <StepBox
        {...box('export')}
        number={3}
        name={t('Export')}
        on={out.on}
        turn={(on) => put({ export: { ...out, on } })}
        note={[settings.format === 'png' || settings.lossless ? FORMATS[settings.format] : `${FORMATS[settings.format]} ${settings.quality}`, settings.long_side ? t('up to {0} px', settings.long_side) : t('full size'), settings.words ? t('with the prompt') : t('without the prompt')].join(' · ')}
      >
        <div className="flex flex-col items-start gap-2">
          <ToggleGroup small label={t('Format')} value={settings.format} onValueChange={(format) => setOut({ format, lossless: format === 'webp' && settings.lossless })} items={(['png', 'jpeg', 'webp'] as const).map((value) => ({ value, label: FORMATS[value] }))} />
          {settings.format !== 'png' && !settings.lossless && (
            <div className="w-full">
              <SliderField label={t('Quality')} value={settings.quality} min={1} max={100} step={1} onChange={(quality) => setOut({ quality })} />
            </div>
          )}
        </div>
        {settings.format === 'webp' && <SwitchField label={t('Lossless')} checked={settings.lossless} onChange={(lossless) => setOut({ lossless })} />}
        <SwitchField label={t('Smaller')} hint={t('Pictures are never made larger')} checked={settings.long_side !== null} onChange={(on) => setOut({ long_side: on ? 1600 : null })} />
        {settings.long_side !== null && <SliderField label={t('Long side')} value={settings.long_side} min={512} max={4096} step={64} format={(value) => `${value} px`} onChange={(long_side) => setOut({ long_side })} />}
        <Small label={t('Generation settings')}>
          <Select small label={t('Generation settings')} className="text-foreground" value={settings.words ? 'keep' : 'remove'} items={[{ value: 'remove', label: t('Remove them') }, { value: 'keep', label: t('Keep the prompt and settings') }]} onValueChange={(words) => setOut({ words: words === 'keep' })} />
        </Small>
        <Small label={t('File names')}>
          <Input aria-label={t('File names')} title="{seed} {model} {index} {n} {date} {id}" value={settings.names} maxLength={100} onChange={(event) => setOut({ names: event.target.value })} className="h-7 text-xs text-foreground" />
        </Small>
        <FolderField label={t('Folder')} value={out.folder || plan?.folder || ''} empty={t('The folder for exports')} onChange={(folder) => put({ export: { ...out, folder } })} />
      </StepBox>
    </div>
  )
}
