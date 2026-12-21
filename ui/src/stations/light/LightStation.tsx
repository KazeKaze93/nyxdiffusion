import { useEffect, useRef, useState } from 'react'

import { FittedPicture } from '@/components/FittedPicture'
import { api } from '@/api'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { Field, Select, SliderField } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import { useHoldKey } from '@/lib/holdKey'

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
const THUMB = 'relative h-20 w-[62px] shrink-0 overflow-hidden rounded-[5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60'
const LABEL = 'absolute left-1 top-1 rounded bg-[hsl(var(--canvas)/0.85)] px-1 text-xs tabular-nums'
const QUIET =
  'h-8 rounded-md border border-input text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:text-muted-foreground disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground'

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
/** A model's name without its folder and kind: "flux-2-klein-4b". */
const plain = (name: string) => name.split(/[\\/]/).pop()!.replace(/\.(safetensors|gguf|ckpt|pt)$/i, '')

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

  const [light, setLight] = useState<Light>(START)
  // Which light the dial and the sliders move: 0 the first, 1 and 2 the others.
  const [editing, setEditing] = useState(0)
  // Painting light by hand on the picture: on or off, the brush, the stroke being drawn.
  const [painting, setPainting] = useState(false)
  const [brush, setBrush] = useState(0.06)
  // The stroke being drawn: its points, the picture's box and where it stands in the layer over it.
  const [drawing, setDrawing] = useState<{ points: [number, number][]; box: DOMRect; left: number; top: number } | null>(null)
  const shownImage = useRef<HTMLImageElement>(null)
  const [touched, setTouched] = useState(false)
  const [preview, setPreview] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [model, setModel] = useState('')
  const [count, setCount] = useState(limits?.count ?? 4)
  const [jobId, setJobId] = useState<string | null>(null)
  const [asked, setAsked] = useState(0)
  const [shown, setShown] = useState<string | null>(null)
  const [original, setOriginal] = useState(false)
  // The version the model pass starts from: it becomes the picture's latest, and is not "another picture".
  const carried = useRef<string | null>(null)
  const dial = useRef<HTMLDivElement>(null)

  const job = jobs.find((entry) => entry.id === jobId)
  const running = job?.state === 'waiting' || job?.state === 'running'
  const variants = job?.pictures ?? []
  const chosen = models.includes(model) ? model : (models[0] ?? '')

  // Another picture sent here, or a version kept: nothing of the last one is shown.
  useEffect(() => {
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

  const others = light.more ?? []
  const current: Other = editing > 0 && others[editing - 1] ? others[editing - 1] : light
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
  const strokes = light.painted ?? []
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
    change({ more: [...others, added(light)] })
    setEditing(others.length + 1)
  }
  const removeLight = () => {
    if (editing === 0) return
    const more = others.filter((_, place) => place !== editing - 1)
    change({ more: more.length ? more : undefined })
    setEditing(0)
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
      await useStore.getState().promote(shown, 'relit')
      return
    }
    if (!touched) return
    setBusy(t('Lighting the picture at its size…'))
    try {
      const tray = await keepLit()
      if (tray) useStore.setState({ tray, error: '', unkept: '', kept: useStore.getState().kept + 1, notice: t('Kept.') })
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
        byBackground && backdrop ? [backdrop] : undefined)
      setJobId(started)
      if (started === null) setAsked(0) // it could not be asked for: the page says why
    } catch (failed) {
      useStore.setState({ error: said(failed) })
    } finally {
      setBusy('')
    }
  }

  useUnkept(t('Relight has changes you have not kept'), touched ? asking : variants.length ? `${jobId}:${shown ?? ''}` : '')
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    keep: () => void keep(),
    canKeep: (!!shown || touched) && !running && !busy,
    keepHint: shown ? t('Keep the variant on show: it takes the place of this picture in the tray') : t('Keep this light: it takes the place of this picture in the tray'),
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

  // `\` held shows the picture, as the button under it does.
  useHoldKey(setOriginal, !!shown)
  if (!fixing || !source) {
    return <p className="m-auto text-sm text-muted-foreground">{t('Pick a picture and send it here from the tray.')}</p>
  }
  const onShow = original ? api.imageUrl(source, 'full') : shown ? api.imageUrl(shown, 'full') : touched && preview ? preview : api.imageUrl(source, 'full')
  const coming = running ? Math.max(0, (job?.total ?? asked) - variants.length) : 0
  const lights: Other[] = [light, ...others]

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1 items-center justify-center bg-canvas p-3">
          <div className="relative flex h-full w-full items-center justify-center">
            <FittedPicture imgRef={shownImage} src={onShow} testId="light-shown" />
            {painting && (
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
          </div>
          {busy && <p className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md bg-background/90 px-3 py-1.5 text-xs">{busy}</p>}
        </div>
        {asked > 0 && (
          <div className="flex h-[100px] shrink-0 items-center gap-2 overflow-x-auto border-t bg-background px-3">
            <button type="button" onClick={() => setShown(null)} className={cn(THUMB, shown === null && 'ring-2 ring-foreground')} title={t('The picture as it is')}>
              <img src={api.imageUrl(source, 'thumb')} alt="" className="h-full w-full object-cover" />
              <span className={LABEL}>{t('Picture')}</span>
            </button>
            {variants.map((id, index) => (
              <button
                key={id}
                type="button"
                aria-label={t('Variant {0}', index + 1)}
                aria-pressed={shown === id}
                onClick={() => setShown(id)}
                className={cn(THUMB, shown === id && 'ring-2 ring-foreground')}
              >
                <img src={api.imageUrl(id, 'thumb')} alt="" className="h-full w-full object-cover" />
                <span className={LABEL}>{index + 1}</span>
              </button>
            ))}
            {Array.from({ length: coming }, (_, place) => (
              <div
                key={`coming-${place}`}
                className="flex h-20 w-[62px] shrink-0 items-center justify-center rounded-[5px] border border-dashed border-input text-xs tabular-nums text-muted-foreground"
              >
                {variants.length + place + 1}
              </div>
            ))}
          </div>
        )}
      </div>
      <aside aria-label={t('Relight')} className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l bg-card p-3.5">
        <div role="group" aria-label={t('Lights')} className="flex flex-wrap items-center gap-1.5">
          {lights.map((one, place) => (
            <button
              key={place}
              type="button"
              aria-pressed={editing === place}
              onClick={() => setEditing(place)}
              className={cn(QUIET, 'flex items-center gap-1.5 px-2.5', editing === place && 'bg-accent ring-1 ring-foreground')}
            >
              <span className="size-3 rounded-full border border-input" style={{ background: one.colour }} />
              {t('Light {0}', place + 1)}
            </button>
          ))}
          {others.length < MORE && (
            <button type="button" onClick={addLight} className={cn(QUIET, 'px-2.5')} title={t('Another light from its own side, with its own colour')}>
              {t('Add a light')}
            </button>
          )}
        </div>
        <Field label={t('Where the light comes from')} hint={t('Drag the dot: round the dial is the side, the middle is straight in front')}>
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
              className="relative cursor-crosshair touch-none rounded-full border border-input bg-[radial-gradient(circle,hsl(var(--muted))_0%,transparent_75%)]"
              style={{ width: DIAL, height: DIAL }}
            >
              <span className="absolute left-1/2 top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground/60" />
              {lights.map((one, place) => {
                const [dotX, dotY] = dialPoint(one)
                return (
                  <span
                    key={place}
                    data-testid={`light-dot-${place + 1}`}
                    className={cn(
                      'absolute -translate-x-1/2 -translate-y-1/2 rounded-full shadow',
                      place === editing ? 'z-10 size-4 border-2 border-foreground' : 'size-3 border border-muted-foreground',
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
                className={cn('size-7 rounded-full border border-input outline-none focus-visible:ring-2 focus-visible:ring-ring/60', current.colour === colour && 'ring-2 ring-foreground')}
                style={{ background: colour }}
              />
            ))}
            <input
              type="color"
              aria-label={t('Another colour')}
              title={t('Another colour')}
              value={current.colour}
              onChange={(event) => changeCurrent({ colour: event.target.value })}
              className="h-7 w-9 cursor-pointer rounded border border-input bg-transparent"
            />
          </div>
        </Field>
        <SliderField label={t('Strength')} value={current.strength} min={0} max={100} step={1} onChange={(strength) => changeCurrent({ strength })} />
        {editing > 0 && (
          <button type="button" onClick={removeLight} className={cn(QUIET, 'px-3')}>
            {t('Remove this light')}
          </button>
        )}
        <SliderField label={t('Light around')} hint={t('How much of the light the picture has stays; low leaves the side away from the light dark')} value={light.ambient} min={0} max={100} step={1} onChange={(ambient) => change({ ambient })} />
        <SliderField label={t('Relief')} hint={t('How deep the shapes are read from the picture')} value={light.relief} min={0} max={100} step={1} onChange={(relief) => change({ relief })} />
        <Field label={t('Light painted by hand')} hint={t('Paint on the picture where light should fall: in the colour of the light being set')}>
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              aria-pressed={painting}
              onClick={() => setPainting((was) => !was)}
              className={cn(QUIET, 'px-3', painting && 'bg-accent ring-1 ring-foreground')}
            >
              {painting ? t('Stop painting') : t('Paint light')}
            </button>
            {painting && (
              <SliderField label={t('Brush size')} value={Math.round(brush * 100)} min={1} max={20} step={1} format={(value) => `${value}%`} onChange={(value) => setBrush(value / 100)} />
            )}
            {strokes.length > 0 && (
              <div className="flex gap-1.5">
                <button type="button" onClick={() => change({ painted: strokes.length > 1 ? strokes.slice(0, -1) : undefined })} className={cn(QUIET, 'flex-1 px-2')}>
                  {t('Take back a stroke')}
                </button>
                <button type="button" onClick={() => change({ painted: undefined })} className={cn(QUIET, 'flex-1 px-2')}>
                  {t('Clear the painting')}
                </button>
              </div>
            )}
            {strokes.length >= MOST_STROKES && <p className="text-[11px] text-muted-foreground">{t('That is as many strokes as there can be: take one back to paint more.')}</p>}
          </div>
        </Field>
        <button type="button" disabled={!touched} onClick={() => {
            setLight(START)
            setEditing(0)
            setPainting(false)
            setTouched(false)
          }} className={cn(QUIET, 'px-3')}>
          {t('Start again')}</button>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <p className="text-[11px] leading-snug text-muted-foreground">
          {t('The preview lights the shapes the picture has, read from its depth: no model. The edit model then makes the light believable, with its shadows and reflections.')}
        </p>
        <div className="sticky -bottom-3.5 -mx-3.5 -mb-3.5 mt-auto flex flex-col gap-1.5 border-t bg-card p-3.5">
          {models.length > 1 ? (
            <Field label={t('Edit model')}>
              <Select label={t('Edit model')} value={chosen} onValueChange={setModel} options={models} renderOption={plain} />
            </Field>
          ) : models.length === 1 ? (
            <p className="text-[11px] text-muted-foreground">{t('Edit model: {0}', plain(models[0]))}</p>
          ) : (
            <p role="note" className="text-xs leading-snug text-muted-foreground">
              {t('No edit model is on disk. Put FLUX.2 Klein, Qwen-Image-Edit or FLUX.1 Kontext with its text encoder and VAE into the model folders: the README lists the files.')}
            </p>
          )}
          {byBackground && (
            <Field label={t('Background')} hint={t('This IC-Light puts the person on a picture of the tray and lights them as that picture lights them: the dial and the painted light are not used.')}>
              <div role="group" aria-label={t('Background')} className="flex flex-wrap gap-1.5">
                {besides.map((entry, index) => (
                  <button
                    key={entry.id}
                    type="button"
                    aria-label={t('Tray picture {0}', index + 1)}
                    aria-pressed={backdrop === entry.id}
                    onClick={() => setBackground(backdrop === entry.id ? null : entry.id)}
                    className={cn(THUMB, 'h-14 w-11', backdrop === entry.id && 'ring-2 ring-foreground')}
                  >
                    <img src={api.imageUrl(entry.final || entry.id, 'thumb')} alt="" className="h-full w-full object-cover" />
                  </button>
                ))}
                {besides.length === 0 && <p className="text-[11px] text-muted-foreground">{t('Put the background picture in the tray first.')}</p>}
              </div>
            </Field>
          )}
          {models.length > 0 && (
            <SliderField label={t('Variants')} value={count} min={limits?.limits.count[0] ?? 1} max={limits?.limits.count[1] ?? 8} step={1} onChange={setCount} />
          )}
          {running && job && (
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-[6px] border border-input pl-3 pr-1.5 text-[13px] tabular-nums">
              <span className="min-w-0 truncate">{job.state === 'waiting' ? t('Waiting') : t('Variant {0} of {1}', Math.min(job.done + 1, job.total), job.total)}</span>
              <button
                type="button"
                onClick={() => void useStore.getState().cancel(job.id)}
                className="h-[26px] shrink-0 rounded-md bg-secondary px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                {t('Cancel')}</button>
            </div>
          )}
          <Button className={cn('h-9 w-full shrink-0', DISABLED)} onClick={() => void finish()} disabled={!ready}>
            {t('Finish by the edit model · {0} {0|variant|variants}', count)}
          </Button>
          {asked > 0 && (
            <button
              type="button"
              disabled={!shown}
              title={t('Or hold the \\ key')}
              onPointerDown={() => setOriginal(true)}
              onPointerUp={() => setOriginal(false)}
              onPointerLeave={() => setOriginal(false)}
              className={cn(QUIET, 'px-3')}
            >
              {t('Hold to see the picture')}</button>
          )}
          {!touched && !asked && <p className="text-[11px] text-muted-foreground">{t('Move the light to see it on the picture.')}</p>}
        </div>
      </aside>
    </div>
  )
}
