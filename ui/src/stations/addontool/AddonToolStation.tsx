import { useEffect, useRef, useState, type PointerEvent } from 'react'

import { ToolPanel } from '@/components/ToolPanel'
import { api } from '@/api'
import { Labeled } from '@/components/Sheet'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { Select, Slider, SwitchField } from '@/components/ui/controls'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { VariantStrip } from '@/components/VariantStrip'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { useHistory } from '@/lib/history'
import { t } from '@/lib/i18n'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { cn } from '@/lib/utils'
import { WordsField } from '@/components/WordsField'
import { useVariants, VariantsField } from '@/components/Variants'
import { useStore } from '@/store'
import type { AddonField, FixAddonTool, Stroke } from '@/types'

import { Segmented } from '../adjust/controls'

/* A tool of Fix an add-on brings (add-ons, stage 4): drawn from what the engine says of it, its
 * settings, a brush for the spot when it takes one, words when it asks for them, and how many
 * tries. The engine runs the add-on's code; what it makes are variants, kept as Repaint's are. */

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const QUIET =
  'h-8 rounded-md border border-input text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-muted-foreground disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT')
}

const defaults = (tool: FixAddonTool) => Object.fromEntries(tool.fields.map((field) => [field.key, field.default])) as Record<string, number | boolean | string>

function Field({ field, value, onChange }: { field: AddonField; value: number | boolean | string; onChange: (value: number | boolean | string) => void }) {
  if (field.kind === 'bool') return <SwitchField label={field.label} checked={!!value} onChange={onChange} />
  if (field.kind === 'choice') {
    const choices = field.choices ?? []
    if (choices.length <= 4) {
      return (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{field.label}</span>
          <Segmented value={String(value)} options={choices.map((choice) => [choice, choice] as [string, string])} onChange={onChange} label={field.label} />
        </div>
      )
    }
    return <Select small label={field.label} value={String(value)} options={choices} onValueChange={onChange} />
  }
  const min = field.min ?? 0
  const max = field.max ?? 1
  const step = field.whole ? 1 : Number(((max - min) / 100).toPrecision(1))
  const number = Number(value)
  return (
    <Labeled label={field.label}>
      {(id) => (
        <div className="flex items-center gap-2">
          <Slider id={id} label={field.label} className="min-w-0 flex-1" min={min} max={max} step={step} value={[number]} onValueChange={([next]) => onChange(next)} />
          <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">{field.whole ? String(number) : number.toFixed(2)}</span>
        </div>
      )}
    </Labeled>
  )
}

/** The tool of an add-on that is in Fix now (`fixTool` is its `addon:<id>:<name>`). */
export function AddonToolStation() {
  const fixTool = useStore((state) => state.fixTool)
  const tool = useStore((state) => state.options?.fixAddons?.find((entry) => entry.tool === state.fixTool))
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  const jobs = useStore((state) => state.jobs)
  const source = picture ? picture.final || picture.id : null

  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [settings, setSettings] = useState<Record<string, number | boolean | string>>(() => (tool ? defaults(tool) : {}))
  const [words, setWords] = useState('')
  const [strokes, setStrokes] = useState<Stroke[]>([])
  const [brush, setBrush] = useState(40)
  const [count, setCount] = useVariants(fixTool)
  const [jobId, setJobId] = useState<string | null>(null)
  const [asked, setAsked] = useState(0)
  const [shown, setShown] = useState<string | null>(null)
  const svg = useRef<SVGSVGElement | null>(null)
  const drawing = useRef(false)

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []

  // Another tool or another picture: its own settings and nothing of the last one.
  useEffect(() => {
    if (tool) setSettings(defaults(tool))
    setWords('')
    setStrokes([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixTool])
  useEffect(() => {
    setSize(null)
    setShown(null)
    setJobId(null)
    setAsked(0)
    setStrokes([])
    if (!source) return
    const image = new Image()
    image.onload = () => setSize({ width: image.naturalWidth, height: image.naturalHeight })
    image.src = api.imageUrl(source, 'full')
    return () => {
      image.onload = null
    }
  }, [source])
  useEffect(() => {
    if (variants.length && shown === null) setShown(variants[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variants.length])

  const needsSpot = !!tool?.mask && strokes.length === 0
  const ready = !!tool && !!size && !needsSpot && !running

  const run = async () => {
    if (!ready || !tool) return
    setShown(null)
    setAsked(count)
    const started = await useStore.getState().fixAddon(tool.tool, settings, tool.words ? words : '', tool.mask ? strokes : [], count)
    setJobId(started)
    if (started === null) setAsked(0)
  }
  const keep = async () => {
    if (shown) await useStore.getState().promote(shown, t('changed'))
  }

  const history = useHistory({ settings, strokes }, (next) => {
    setSettings(next.settings)
    setStrokes(next.strokes)
    setShown(null)
  }, { of: `${fixTool}:${source}` })
  useUnkept(t('{0} has unsaved variants', tool?.label ?? ''), variants.length ? `${jobId}:${shown ?? ''}` : '')
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    undo: history.undo,
    redo: history.redo,
    canUndo: history.canUndo && !running,
    canRedo: history.canRedo && !running,
    keep: () => void keep(),
    canKeep: !!shown && !running,
    keepHint: t('Keep the displayed variant. It replaces the current picture in the tray.'),
    close: () => useStore.getState().closeFix(),
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (typing(event.target)) (event.target as HTMLElement).blur()
        else useStore.getState().closeFix()
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        void run()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, settings, words, strokes, count])

  const compare = useCompare(!!shown)
  const view = useCanvasView(size, { columns: compare.columns, grab: !tool?.mask || !!shown })

  /** Where the pointer is, in the pixels of the picture. */
  const at = (event: PointerEvent): [number, number] | null => {
    const matrix = svg.current?.getScreenCTM()
    if (!svg.current || !matrix) return null
    const point = svg.current.createSVGPoint()
    point.x = event.clientX
    point.y = event.clientY
    const inside = point.matrixTransform(matrix.inverse())
    return [Math.round(inside.x * 10) / 10, Math.round(inside.y * 10) / 10]
  }
  const painting = !!tool?.mask && !shown && !running

  if (!tool) {
    return <p className="m-auto text-sm text-muted-foreground">{t('This tool\'s add-on is disabled.')}</p>
  }
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={size} compare={compare} className={!tool.mask || shown ? 'cursor-grab' : undefined}
        strip={<VariantStrip source={source} job={job} asked={asked} shown={shown} onShow={setShown} />}>
        {size ? (
          <Compared view={view} compare={compare} before={api.imageUrl(source, 'full')} after={shown && api.imageUrl(shown, 'full')}>
            <svg
              ref={svg}
              aria-label={t('The picture')}
              viewBox={`0 0 ${size.width} ${size.height}`}
              preserveAspectRatio="xMidYMid meet"
              className="absolute inset-0 h-full w-full"
              style={{ cursor: painting ? 'crosshair' : undefined, touchAction: 'none' }}
              onPointerDown={(event) => {
                const point = at(event)
                if (!painting || !point || event.button !== 0) return
                drawing.current = true
                ;(event.target as Element).setPointerCapture?.(event.pointerId)
                setStrokes((list) => [...list, { points: [point], width: brush }])
              }}
              onPointerMove={(event) => {
                const point = at(event)
                if (!drawing.current || !point) return
                setStrokes((list) => {
                  const last = list[list.length - 1]
                  return last ? [...list.slice(0, -1), { ...last, points: [...last.points, point] }] : list
                })
              }}
              onPointerUp={() => (drawing.current = false)}
              onPointerCancel={() => (drawing.current = false)}
            >
              {!shown &&
                strokes.map((stroke, index) =>
                  stroke.points.length > 1 ? (
                    <polyline
                      key={index}
                      points={stroke.points.map(([x, y]) => `${x},${y}`).join(' ')}
                      fill="none"
                      stroke="hsl(var(--primary))"
                      strokeOpacity={0.5}
                      strokeWidth={stroke.width}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ) : (
                    <circle key={index} cx={stroke.points[0][0]} cy={stroke.points[0][1]} r={stroke.width / 2} fill="hsl(var(--primary))" fillOpacity={0.5} />
                  ),
                )}
            </svg>
          </Compared>
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
      </CanvasFrame>
      <ToolPanel className="gap-3 overflow-y-auto p-3.5">
        <p className="text-2xs leading-snug text-muted-foreground">
          {tool.description ? t('{0} From the add-on “{1}”.', tool.description, tool.addon) : t('From the add-on “{0}”.', tool.addon)}
        </p>
        {tool.mask && (
          <div className="flex flex-col gap-1">
            <Labeled label={t('Brush')} hint={t('Paint over the spot the tool should work on')}>
              {(id) => (
                <div className="flex items-center gap-2">
                  <Slider id={id} label={t('Brush')} className="min-w-0 flex-1" min={4} max={200} step={1} value={[brush]} onValueChange={([next]) => setBrush(next)} />
                  <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">{brush}</span>
                </div>
              )}
            </Labeled>
            <div className="flex justify-end">
              <button type="button" disabled={!strokes.length} onClick={() => setStrokes([])} className={cn(QUIET, 'px-2.5')}>
                {t('Clear the spot')}</button>
            </div>
          </div>
        )}
        {tool.words && (
          <Labeled label={t('Prompt')} hint={t('What the tool is told to draw or do')}>
            {(id) => <WordsField id={id} rows={3} className={AREA} value={words} spellCheck={false} onChange={(text) => setWords(text)} />}
          </Labeled>
        )}
        {tool.fields.map((field) => (
          <Field key={field.key} field={field} value={settings[field.key] ?? field.default} onChange={(next) => setSettings((now) => ({ ...now, [field.key]: next }))} />
        ))}
        <div className="sticky -bottom-3.5 -mx-3.5 -mb-3.5 mt-auto flex flex-col gap-1.5 border-t bg-card p-3.5">
          {running && job && (
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-sm tabular-nums">
              <span className="min-w-0 truncate">{job.state === 'waiting' ? t('Waiting') : t('Variant {0} of {1}', Math.min(job.done + 1, job.total), job.total)}</span>
              <button
                type="button"
                onClick={() => void useStore.getState().cancel(job.id)}
                className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
              >
                {t('Cancel')}</button>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <VariantsField className="justify-between" value={count} onChange={setCount} />
            <Button variant={variants.length ? 'secondary' : 'default'} className={cn('h-9 w-full', DISABLED)} onClick={() => void run()} disabled={!ready} title="Ctrl+Enter">
              {t('{0} · {1} {1|variant|variants}', tool.label, count)}
            </Button>
          </div>
          {needsSpot && <p className="text-2xs text-muted-foreground">{t('Paint over the spot first.')}</p>}
          {tool.model && <p className="text-2xs text-muted-foreground">{t('It runs the model: the engine must be running.')}</p>}
        </div>
      </ToolPanel>
    </div>
  )
}
