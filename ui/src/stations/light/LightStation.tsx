import { useEffect, useMemo, useRef, useState } from 'react'
import { Eye, EyeOff, X } from 'lucide-react'

import { ToolPanel } from '@/components/ToolPanel'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { THUMB, VariantStrip } from '@/components/VariantStrip'
import { api } from '@/api'
import { EditModel } from '@/components/EditModel'
import { LightSphere } from '@/components/LightSphere'
import { DISABLED } from '@/components/Shell'
import { Button, SMALL_OUTLINE } from '@/components/ui/button'
import { Field, SliderField } from '@/components/ui/controls'
import { useHistory } from '@/lib/history'
import { t } from '@/lib/i18n'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useWork } from '@/lib/work'
import { cn } from '@/lib/utils'
import { useVariants, VariantsField } from '@/components/Variants'
import { keptAs, useStore } from '@/store'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { usePictureSize } from '@/lib/pictureSize'

/** One light, as the server's Light takes it: `from` the side in degrees (0 the right, 90
 * above), `height` how high it stands (90 straight in front), the rest 0..100. */
export type Light = { from: number; height: number; colour: string; strength: number; ambient: number; relief: number; more?: Other[]; painted?: Stroke[] }
/** A stroke of light painted on the picture: its points in shares of the picture's width and
 * height, its brush's radius in shares of the long side, its colour (the server's relight::Stroke). */
export type Stroke = { points: [number, number][]; size: number; colour: string }
/** The most strokes the server takes (relight::MOST_STROKES). */
export const MOST_STROKES = 64
/** A light beside the first: its own side, height, colour and strength; the light around and the
 * relief are the first one's. */
export type Other = Pick<Light, 'from' | 'height' | 'colour' | 'strength'>

export const START: Light = { from: 135, height: 35, colour: '#ffd6a0', strength: 60, ambient: 50, relief: 50 }
/** How many lights there may be beside the first (the server's relight::MORE). */
export const MORE = 2
/** Where a light added stands: across from the first, cool. */
export const added = (first: Other): Other => ({ from: (first.from + 180) % 360, height: first.height, colour: '#9fc4ff', strength: 40 })
const DIAL = 132
const ROW_BUTTON = 'grid size-6 shrink-0 place-items-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Where on the dial a light stands: the side round it, the height inwards (the middle is
 * straight in front), in shares of its radius from its middle. */
export function dialPoint(light: Pick<Light, 'from' | 'height'>): [number, number] {
  const out = (90 - light.height) / 85
  const angle = (light.from * Math.PI) / 180
  return [Math.cos(angle) * out, -Math.sin(angle) * out]
}

/** The light a point on the dial (in shares of its radius from its middle) stands for. */
export function dialLight(x: number, y: number): Pick<Light, 'from' | 'height'> {
  const out = Math.min(1, Math.hypot(x, y))
  const from = Math.round(((Math.atan2(-y, x) * 180) / Math.PI + 360) % 360)
  return { from, height: Math.round(90 - out * 85) }
}

/** The Light tool of the Fix station: the picture lit anew from a side, by its depth read as a
 * relief, with no model; the preview follows the dial at once. An edit model can then finish
 * it, made believable (a few variants, as Change makes). */
export function LightStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  const limits = useStore((state) => state.options?.instruct)
  const jobs = useStore((state) => state.jobs)
  const source = picture ? picture.final || picture.id : null
  // The edit models, then IC-Light's files (they light the picture as the preview shows it, on SD 1.5).
  const models = [...(limits?.models ?? []), ...(limits?.relights ?? []).filter((one) => !(limits?.models ?? []).includes(one))]
  const swatches: [string, string][] = [
    ['#ffd6a0', t('Warm')],
    ['#ffffff', t('Daylight')],
    ['#9fc4ff', t('Cool')],
    ['#ff9a5a', t('Sunset')],
    ['#c58cff', t('Neon')],
  ]

  // IC-Light's file that lights the picture by a background: the tray picture it is lit by.
  const tray = useStore((state) => state.tray)
  const [background, setBackground] = useState<string | null>(null)
  const besides = tray.filter((entry) => entry.id !== fixing)

  const [set, setLight] = useWork<Light>('light.light', fixing, START)
  // The lights switched off (0 the first): kept as they are set, and not lit.
  const [off, setOff] = useWork<number[]>('light.off', fixing, [])
  const light = useMemo<Light>(() => {
    if (!off.length) return set
    const more = (set.more ?? []).filter((_, place) => !off.includes(place + 1))
    return { ...set, strength: off.includes(0) ? 0 : set.strength, more: more.length ? more : undefined }
  }, [set, off])
  // Which light the dial and the sliders move: 0 the first, 1 and 2 the others.
  const [editing, setEditing] = useWork('light.editing', fixing, 0)
  // Painting light by hand on the picture: on or off, the brush, the stroke being drawn.
  const [painting, setPainting] = useState(false)
  const [brush, setBrush] = useState(0.06)
  // The stroke being drawn: its points, the picture's box and where it stands in the layer over it.
  const [drawing, setDrawing] = useState<{ points: [number, number][]; box: DOMRect; left: number; top: number } | null>(null)
  const shownImage = useRef<HTMLDivElement>(null)
  const [touched, setTouched] = useWork('light.touched', fixing, false)
  const [preview, setPreview] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [model, setModel] = useState('')
  const [count, setCount] = useVariants('relight')
  const [jobId, setJobId] = useWork<string | null>('light.job', fixing, null)
  const [asked, setAsked] = useWork('light.asked', fixing, 0)
  const [shown, setShown] = useWork<string | null>('light.shown', fixing, null)
  // The version the model pass starts from: it becomes the picture's latest, and is not "another picture".
  const carried = useRef<string | null>(null)
  // Undo of that version puts a copy of the one before on top: the variants stay beside it.
  const undoing = useRef(false)
  const dial = useRef<HTMLDivElement>(null)

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []
  const chosen = models.includes(model) ? model : (models[0] ?? '')

  // The light is of the picture; what is shown is of its version: a version kept starts anew.
  const [version, setVersion] = useWork('light.version', fixing, source)
  useEffect(() => {
    if (source === version) return
    setVersion(source)
    if (undoing.current) {
      undoing.current = false
      carried.current = source
    }
    if (source !== null && source === carried.current) return
    carried.current = null
    setShown(null)
    setJobId(null)
    setAsked(0)
    setTouched(false)
  }, [source])

  // The first variant made is put on show.
  useEffect(() => {
    if (variants.length && shown === null) setShown(variants[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variants.length])

  // ---- the preview: made again a moment after the light moves, the last asked shown
  const asking = JSON.stringify(light)
  useEffect(() => {
    if (!fixing || !source || !touched) {
      setPreview((was) => (was && URL.revokeObjectURL(was), ''))
      return
    }
    const control = new AbortController()
    const timer = window.setTimeout(() => {
      api.relightPreview(fixing, source, light, control.signal).then(
        (url) => {
          if (control.signal.aborted) return URL.revokeObjectURL(url)
          setPreview((was) => (was && URL.revokeObjectURL(was), url))
          setError('')
        },
        (failed) => {
          if (!control.signal.aborted) setError(said(failed))
        },
      )
    }, 120)
    return () => {
      window.clearTimeout(timer)
      control.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asking, source, touched])
  useEffect(() => () => setPreview((was) => (was && URL.revokeObjectURL(was), '')), [])

  const others = set.more ?? []
  const current: Other = editing > 0 && others[editing - 1] ? others[editing - 1] : set
  const change = (part: Partial<Light>) => {
    setLight((was) => ({ ...was, ...part }))
    setTouched(true)
    setShown(null)
  }
  /** Moves the light being set: the first one, or one of the others. */
  const changeCurrent = (part: Partial<Other>) => {
    if (editing === 0 || !others[editing - 1]) return change(part)
    change({ more: others.map((one, place) => (place === editing - 1 ? { ...one, ...part } : one)) })
  }
  const strokes = set.painted ?? []
  /** Where a pointer is on the picture shown, in shares of it. */
  const share = (event: React.PointerEvent, box: DOMRect): [number, number] => [
    Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
    Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
  ]
  const startStroke = (event: React.PointerEvent) => {
    const box = shownImage.current?.getBoundingClientRect()
    if (!painting || !box || strokes.length >= MOST_STROKES) return
    const layer = event.currentTarget.getBoundingClientRect()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrawing({ points: [share(event, box)], box, left: box.left - layer.left, top: box.top - layer.top })
  }
  const moveStroke = (event: React.PointerEvent) => {
    if (!drawing) return
    const next = share(event, drawing.box)
    const [x, y] = drawing.points[drawing.points.length - 1]
    // A point every so often, not one at every move: the server takes 4000 in all.
    if (Math.hypot(next[0] - x, next[1] - y) < 0.006) return
    setDrawing({ ...drawing, points: [...drawing.points, next] })
  }
  const endStroke = () => {
    if (!drawing) return
    const round = (value: number) => Math.round(value * 10000) / 10000
    const points = drawing.points.map(([x, y]) => [round(x), round(y)] as [number, number])
    change({ painted: [...strokes, { points, size: brush, colour: current.colour }] })
    setDrawing(null)
  }
  const addLight = () => {
    if (others.length >= MORE) return
    change({ more: [...others, added(set)] })
    setEditing(others.length + 1)
  }
  const removeLight = (place: number) => {
    const more = others.filter((_, at) => at !== place - 1)
    change({ more: more.length ? more : undefined })
    setOff((was) => was.filter((at) => at !== place).map((at) => (at > place ? at - 1 : at)))
    setEditing((was) => (was === place ? 0 : was > place ? was - 1 : was))
  }
  const switchLight = (place: number) => {
    setOff((was) => (was.includes(place) ? was.filter((at) => at !== place) : [...was, place]))
    setTouched(true)
    setShown(null)
  }
  const fromDial = (event: React.PointerEvent) => {
    const box = dial.current?.getBoundingClientRect()
    if (!box) return
    const half = box.width / 2
    changeCurrent(dialLight((event.clientX - box.left - half) / half, (event.clientY - box.top - half) / half))
  }

  // ---- keeping: the preview at full size, or the variant on show
  const keepLit = async () => {
    if (!fixing || !source) return null
    const { tray } = await api.relightKeep(fixing, source, light)
    return tray
  }
  const keep = async () => {
    if (busy || running) return
    if (shown) {
      await useStore.getState().promote(shown, t('relit'))
      return
    }
    if (!touched) return
    setBusy(t('Lighting the picture at its size…'))
    try {
      const tray = await keepLit()
      if (tray) useStore.setState(keptAs(picture, tray))
    } catch (failed) {
      useStore.setState({ error: said(failed) })
    } finally {
      setBusy('')
    }
  }

  // ---- finishing by the edit model: the light kept as a version, then the model makes it believable
  const byBackground = (limits?.backgrounds ?? []).includes(chosen) && !(limits?.models ?? []).includes(chosen)
  const backdrop = besides.some((entry) => entry.id === background) ? background : null
  const ready = !!source && touched && !!chosen && !running && !busy && (!byBackground || !!backdrop)
  const finish = async () => {
    if (!ready || !fixing) return
    setBusy(t('Lighting the picture at its size…'))
    try {
      const tray = await keepLit()
      if (!tray) return
      const entry = tray.find((one) => one.id === fixing)
      carried.current = entry ? entry.final || entry.id : null
      useStore.setState({ tray, error: '', unkept: '' })
      const { words, short } = await api.relightWords(light)
      setTouched(false)
      setShown(null)
      setAsked(count)
      // IC-Light reads tags, not an ask: the light alone.
      const started = await useStore.getState().instruct(!(limits?.models ?? []).includes(chosen) ? short : words, chosen, count,
        byBackground && backdrop ? [backdrop] : undefined, undefined, undefined, 'light')
      setJobId(started)
      if (started === null) setAsked(0) // it could not be asked for: the page says why
      const before = picture && (picture.final || picture.id)
      if (started !== null && before && carried.current !== before) {
        const notice = t('This lighting is kept as a new version: the model works from it.')
        const run = () => {
          undoing.current = true
          void useStore.getState().makeCurrent(before, t('The version before it is the current one again. The one kept stays among the versions.')).then((done) => {
            if (!done) undoing.current = false
          })
        }
        useStore.setState({ notice, noticeUndo: { notice, run } })
      }
    } catch (failed) {
      useStore.setState({ error: said(failed) })
    } finally {
      setBusy('')
    }
  }

  // The light's own steps: the dial, the sliders, the lights switched and the strokes.
  const kept = { set, off }
  const history = useHistory(kept, (next) => {
    setLight(next.set)
    setOff(next.off)
    setTouched(next.off.length > 0 || JSON.stringify(next.set) !== JSON.stringify(START))
    setShown(null)
    setEditing((place) => Math.min(place, next.set.more?.length ?? 0))
  }, { of: source })
  useUnkept(t('Relight has unsaved changes'), touched ? asking : variants.length || running ? `${jobId}:${shown ?? ''}` : '', { job: touched || variants.length ? null : jobId })
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    undo: history.undo,
    redo: history.redo,
    canUndo: history.canUndo && !running && !busy,
    canRedo: history.canRedo && !running && !busy,
    keep: () => void keep(),
    canKeep: (!!shown || touched) && !running && !busy,
    keepHint: shown ? t('Keep the displayed variant. It replaces the current picture in the tray.') : t('Keep this lighting. It replaces the current picture in the tray.'),
    close: () => useStore.getState().closeFix(),
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.key === 'Escape' && !(target && (target.tagName === 'INPUT' || target.tagName === 'SELECT'))) useStore.getState().closeFix()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // What is judged: a variant of the model, else the preview of the light.
  const after = shown ? api.imageUrl(shown, 'full') : touched && preview ? preview : null
  const compare = useCompare(!!after)
  const size = usePictureSize(shown ?? source)
  const view = useCanvasView(size, { columns: compare.columns, grab: !painting })
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }
  const lights: Other[] = [set, ...others]
  const own = !swatches.some(([colour]) => colour === current.colour)

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={size} compare={compare} className={painting ? undefined : 'cursor-grab'}
        strip={<VariantStrip source={source} job={job} asked={asked} shown={shown} onShow={setShown} />}>
        <Compared view={view} compare={compare} before={api.imageUrl(source, 'full')} after={after} boxRef={shownImage} testId="light-shown" />
        {painting && compare.mode !== 'side' && (
          <div
            role="presentation"
            data-testid="light-paint"
            onPointerDown={startStroke}
            onPointerMove={moveStroke}
            onPointerUp={endStroke}
            onPointerCancel={endStroke}
            className="absolute inset-0 cursor-crosshair touch-none"
          >
            {drawing && (
              <svg
                className="pointer-events-none absolute"
                style={{ left: drawing.left, top: drawing.top, width: drawing.box.width, height: drawing.box.height }}
                viewBox={`0 0 ${drawing.box.width} ${drawing.box.height}`}
              >
                <polyline
                  points={drawing.points.map(([x, y]) => `${x * drawing.box.width},${y * drawing.box.height}`).join(' ')}
                  fill="none"
                  stroke={current.colour}
                  strokeOpacity={0.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2 * brush * Math.max(drawing.box.width, drawing.box.height)}
                />
              </svg>
            )}
          </div>
        )}
        {busy && <p role="status" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md bg-background/90 px-3 py-1.5 text-xs">{busy}</p>}
      </CanvasFrame>
      <ToolPanel aria-label={t('Relight')} className="gap-3 overflow-y-auto p-3.5">
        <div className="flex flex-col gap-1">
          <ul aria-label={t('Lights')} className="flex flex-col gap-1">
            {lights.map((one, place) => (
              <li key={place} className={cn('flex h-8 items-center gap-1 rounded-md border border-input pr-1', editing === place && 'border-chosen bg-accent')}>
                <button type="button" aria-pressed={editing === place} onClick={() => setEditing(place)}
                  className={cn('flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-left text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', off.includes(place) && 'text-muted-foreground')}>
                  <span className={cn('size-3 shrink-0 rounded-full border border-input', off.includes(place) && 'opacity-40')} style={{ background: one.colour }} />
                  {t('Light {0}', place + 1)}
                </button>
                <button type="button" aria-pressed={!off.includes(place)} aria-label={off.includes(place) ? t('Turn light {0} on', place + 1) : t('Turn light {0} off', place + 1)}
                  title={off.includes(place) ? t('Turn light {0} on', place + 1) : t('Turn light {0} off', place + 1)} onClick={() => switchLight(place)} className={ROW_BUTTON}>
                  {off.includes(place) ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
                </button>
                {place > 0 && (
                  <button type="button" aria-label={t('Remove light {0}', place + 1)} title={t('Remove light {0}', place + 1)} onClick={() => removeLight(place)} className={ROW_BUTTON}>
                    <X className="size-3.5" aria-hidden />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {others.length < MORE && (
            <button type="button" onClick={addLight} className="self-start rounded px-1 text-xs text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring" title={t('Another light from its own side, with its own colour')}>
              {t('Add a light')}
            </button>
          )}
        </div>
        <Field label={t('Where the light comes from')} hint={t('Drag over the sphere: the side the light comes from; the middle is straight in front')}>
          <div className="flex justify-center py-1">
            <div
              ref={dial}
              role="presentation"
              data-testid="light-dial"
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId)
                fromDial(event)
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) fromDial(event)
              }}
              className="relative cursor-crosshair touch-none rounded-full ring-1 ring-input"
              style={{ width: DIAL, height: DIAL }}
            >
              <LightSphere size={DIAL} lights={lights.filter((_, place) => !off.includes(place))} ambient={light.ambient} />
              {lights.map((one, place) => {
                if (off.includes(place)) return null
                const [dotX, dotY] = dialPoint(one)
                return (
                  <span
                    key={place}
                    data-testid={`light-dot-${place + 1}`}
                    className={cn(
                      'absolute -translate-x-1/2 -translate-y-1/2 rounded-full shadow',
                      place === editing ? 'z-10 size-4 border-2 border-white ring-1 ring-black' : 'size-3 border border-white ring-1 ring-black/60',
                    )}
                    style={{ left: `${50 + dotX * 50}%`, top: `${50 + dotY * 50}%`, background: one.colour }}
                  />
                )
              })}
            </div>
          </div>
        </Field>
        <SliderField label={t('Side')} value={current.from} min={0} max={360} step={1} format={(value) => `${value}°`} onChange={(from) => changeCurrent({ from })} />
        <SliderField label={t('Height')} hint={t('Low makes long shadows; 90 is straight in front')} value={current.height} min={5} max={90} step={1} format={(value) => `${value}°`} onChange={(height) => changeCurrent({ height })} />
        <Field label={t('Colour')}>
          <div className="flex flex-wrap items-center gap-1.5">
            {swatches.map(([colour, name]) => (
              <button
                key={colour}
                type="button"
                title={name}
                aria-label={name}
                aria-pressed={current.colour === colour}
                onClick={() => changeCurrent({ colour })}
                className={cn('size-7 rounded-full border border-input outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', current.colour === colour && 'ring-2 ring-chosen')}
                style={{ background: colour }}
              />
            ))}
            {/* Round as the others: the colours of the wheel until one of its own is chosen. */}
            <label title={t('Another colour')} className={cn('relative size-7 cursor-pointer overflow-hidden rounded-full border border-input focus-within:border-ring focus-within:ring-1 focus-within:ring-ring', own && 'ring-2 ring-chosen')}
              style={{ background: own ? current.colour : 'conic-gradient(red, yellow, lime, aqua, blue, magenta, red)' }}>
              <input type="color" aria-label={t('Another colour')} value={current.colour} onChange={(event) => changeCurrent({ colour: event.target.value })} className="absolute inset-0 size-full cursor-pointer opacity-0" />
            </label>
          </div>
        </Field>
        <SliderField label={t('Strength')} value={current.strength} min={0} max={100} step={1} onChange={(strength) => changeCurrent({ strength })} />
        <SliderField label={t('Ambient light')} hint={t('How much of the light the picture has stays; low leaves the side away from the light dark')} value={set.ambient} min={0} max={100} step={1} onChange={(ambient) => change({ ambient })} />
        <SliderField label={t('Relief')} hint={t('How strongly the picture\'s depth affects the shapes')} value={set.relief} min={0} max={100} step={1} onChange={(relief) => change({ relief })} />
        <Field label={t('Light painted by hand')} hint={t('Paint on the picture where light should fall: in the colour of the light being set')}>
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              aria-pressed={painting}
              onClick={() => setPainting((was) => !was)}
              className={cn(SMALL_OUTLINE, 'px-3', painting && 'border-chosen bg-chosen-soft')}
            >
              {painting ? t('Stop painting') : t('Paint light')}
            </button>
            {painting && (
              <SliderField label={t('Brush size')} value={Math.round(brush * 100)} min={1} max={20} step={1} format={(value) => `${value}%`} onChange={(value) => setBrush(value / 100)} />
            )}
            {strokes.length > 0 && (
              <div className="flex gap-1.5">
                <button type="button" onClick={() => change({ painted: strokes.length > 1 ? strokes.slice(0, -1) : undefined })} className={cn(SMALL_OUTLINE, 'flex-1 px-2')}>
                  {t('Undo a stroke')}
                </button>
                <button type="button" onClick={() => change({ painted: undefined })} className={cn(SMALL_OUTLINE, 'flex-1 px-2')}>
                  {t('Clear the painting')}
                </button>
              </div>
            )}
            {strokes.length >= MOST_STROKES && <p className="text-2xs text-muted-foreground">{t('Stroke limit reached: undo one to paint more.')}</p>}
          </div>
        </Field>
        <button type="button" disabled={!touched} onClick={() => {
            setLight(START)
            setEditing(0)
            setOff([])
            setPainting(false)
            setTouched(false)
          }} className={cn(SMALL_OUTLINE, 'px-3')}>
          {t('Start again')}</button>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <div className="sticky -bottom-3.5 -mx-3.5 -mb-3.5 mt-auto flex flex-col gap-1.5 border-t bg-card p-3.5">
          <EditModel models={models} value={chosen} onChange={setModel} />
          {byBackground && (
            <Field label={t('Background')} hint={t('This IC-Light places the person on a tray picture and matches its lighting. The dial and painted light are not used.')}>
              <div role="group" aria-label={t('Background')} className="flex flex-wrap gap-1.5">
                {besides.map((entry, index) => (
                  <button
                    key={entry.id}
                    type="button"
                    aria-label={t('Tray picture {0}', index + 1)}
                    aria-pressed={backdrop === entry.id}
                    onClick={() => setBackground(backdrop === entry.id ? null : entry.id)}
                    className={cn(THUMB, 'h-14 w-11', backdrop === entry.id && 'ring-2 ring-chosen')}
                  >
                    <img src={api.imageUrl(entry.final || entry.id, 'thumb')} alt="" className="h-full w-full object-cover" />
                  </button>
                ))}
                {besides.length === 0 && <p className="text-2xs text-muted-foreground">{t('Put the background picture in the tray first.')}</p>}
              </div>
            </Field>
          )}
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
            {models.length > 0 && <VariantsField className="justify-between" value={count} onChange={setCount} />}
            <Button className={cn('h-9 w-full', DISABLED)} onClick={() => void finish()} disabled={!ready}>
              {t('Apply light · {0} {0|variant|variants}', count)}
            </Button>
          </div>
          {models.length > 0 && <p className="text-2xs leading-snug text-muted-foreground">{t('The model redraws the picture in this light, with its shadows and reflections. Keep takes the preview as it is.')}</p>}
          {!touched && !asked && <p className="text-2xs text-muted-foreground">{t('Move the light to see it on the picture.')}</p>}
        </div>
      </ToolPanel>
    </div>
  )
}
