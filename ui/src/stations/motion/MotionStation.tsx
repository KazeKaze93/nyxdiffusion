import { useEffect, useRef, useState } from 'react'

import { ToolPanel } from '@/components/ToolPanel'
import { CanvasFrame } from '@/components/CanvasFrame'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { useHistory } from '@/lib/history'
import { usePictureSize } from '@/lib/pictureSize'
import { crisp } from '@/lib/fit'
import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { PlayerBar } from '@/components/Player'
import { SliderField, SwitchField, ToggleGroup } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { sizeOf, useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { cameToNothing } from '@/lib/toolJob'
import { useWork } from '@/lib/work'
import { useStore } from '@/store'
import type { Picture } from '@/types'

/* Motion, a tool of Fix: a looping film made from the still with no
 * model. The camera moves over the picture cut into layers by its depth (Push in, Orbit, Sway),
 * or pans and zooms over it whole. The server makes a small film to loop as the preview
 * (motion.rs, by the app's own ffmpeg); Keep makes it at its size and keeps it as a film of its
 * own, which the Video station shows. */

export type Move = 'push' | 'orbit' | 'sway' | 'zoom' | 'pan' | 'paint'
/** A stroke painted for the Painted move: its points in shares of the picture, its width in
 * percent of the long side. */
export type Stroke = { how: 'flow' | 'sway' | 'area' | 'part' | 'eyes'; width: number; points: [number, number][] }
const MOST_STROKES = 64
const MOST_POINTS = 400
const BRUSH_KEY = 'nyxdiffusion.motion.brush'
export type Overlay = 'none' | 'snow' | 'rain' | 'petals' | 'embers' | 'dust'
export type Light = 'none' | 'ripples' | 'caustics' | 'rays' | 'shine' | 'glitter'
export type PartMove = 'none' | 'sway' | 'pulse' | 'shake' | 'spin'
export type Motion = {
  move: Move; strength: number; focus: number; seconds: number; fps: 24 | 30; size: 0 | 720 | 1080
  overlay: Overlay; amount: number; place: 'front' | 'behind'; light: Light; glow: number
  part: PartMove; swing: number
  blink: boolean; glance: boolean
}

export const START: Motion = {
  move: 'push', strength: 50, focus: 70, seconds: 6, fps: 24, size: 1080, overlay: 'none', amount: 50, place: 'front', light: 'none', glow: 50, part: 'none', swing: 50, blink: false, glance: false,
}
const PARTS: { value: PartMove; label: string; hint: string }[] = [
  { value: 'none', label: t('None'), hint: t('No part moves on its own') },
  { value: 'sway', label: t('Sway'), hint: t('Swings back and forth from where you start painting it: a lantern from its hook, a tree from its foot') },
  { value: 'pulse', label: t('Pulse'), hint: t('Grows and shrinks a little: a heart, a glowing orb, a bubble') },
  { value: 'shake', label: t('Shake'), hint: t('Trembles fast in place: a ringing phone, something cold or scared') },
  { value: 'spin', label: t('Spin'), hint: t('Turns round its middle: a wheel, a fan, a coin, a star') },
]
const LIGHTS: { value: Light; label: string; hint: string }[] = [
  { value: 'none', label: t('None'), hint: t('No light or water') },
  { value: 'ripples', label: t('Ripples'), hint: t('Small waves roll along your strokes and bend what is under them: a lake, a puddle, a pool') },
  { value: 'caustics', label: t('Caustics'), hint: t('The bright moving net that sunlight draws through shallow water') },
  { value: 'rays', label: t('Rays'), hint: t('Rays shimmer out from the brightest place: the sun, a lamp, a window') },
  { value: 'shine', label: t('Shine'), hint: t('A bright band sweeps across along your strokes, then rests: metal, glass, a blade') },
  { value: 'glitter', label: t('Glitter'), hint: t('Sparkles twinkle on the brightest places: snow, jewels, sequins, water in the sun') },
]
const OVERLAYS: { value: Overlay; label: string; hint: string }[] = [
  { value: 'none', label: t('None'), hint: t('No particles') },
  { value: 'snow', label: t('Snow'), hint: t('Soft flakes falling and swaying') },
  { value: 'rain', label: t('Rain'), hint: t('Fast slanted streaks') },
  { value: 'petals', label: t('Petals'), hint: t('Pink petals drifting down and turning') },
  { value: 'embers', label: t('Embers'), hint: t('Glowing sparks rising and flickering') },
  { value: 'dust', label: t('Dust'), hint: t('Faint motes floating in the light') },
]
const BY_DEPTH: Move[] = ['push', 'orbit', 'sway']
const KEY = 'nyxdiffusion.motion'

const MOVES: { value: Move; label: string; hint: string }[] = [
  { value: 'push', label: t('Push in'), hint: t('The camera moves in and back: the near parts grow faster than the far') },
  { value: 'orbit', label: t('Orbit'), hint: t('The camera circles a little: near and far slide past each other') },
  { value: 'sway', label: t('Sway'), hint: t('The camera sways from side to side') },
  { value: 'zoom', label: t('Zoom'), hint: t('The whole picture zooms in and back, with no depth') },
  { value: 'pan', label: t('Pan'), hint: t('The whole picture slides from side to side, with no depth') },
  { value: 'paint', label: t('Painted'), hint: t('Only the parts you paint move: they flow on or sway along your strokes; the rest stays still') },
]

function storedBrush(): { how: Stroke['how']; width: number; shown: boolean } {
  try {
    const kept = JSON.parse(localStorage.getItem(BRUSH_KEY) ?? 'null') as { how?: string; width?: number; shown?: boolean } | null
    const width = typeof kept?.width === 'number' && kept.width >= 1 && kept.width <= 30 ? Math.round(kept.width) : 8
    const how = kept?.how === 'sway' || kept?.how === 'area' || kept?.how === 'part' || kept?.how === 'eyes' ? kept.how : 'flow'
    return { how, width, shown: kept?.shown !== false }
  } catch {
    return { how: 'flow', width: 8, shown: true }
  }
}

/** The strokes drawn over the picture shown at `size` (pixels): a band as wide as the brush and
 * a line with an arrow along it, the way the part moves. While `drawing`, the pointer paints. */
function StrokeLayer({ strokes, size, drawing, brush, onStroke }: {
  strokes: Stroke[]
  size: { width: number; height: number }
  drawing: boolean
  brush: { how: Stroke['how']; width: number }
  onStroke: (stroke: Stroke) => void
}) {
  const [now, setNow] = useState<[number, number][] | null>(null)
  const long = Math.max(size.width, size.height)
  const at = (event: React.PointerEvent<SVGSVGElement>): [number, number] => {
    const box = event.currentTarget.getBoundingClientRect()
    const share = (value: number) => Math.min(1, Math.max(0, value))
    return [share((event.clientX - box.left) / box.width), share((event.clientY - box.top) / box.height)]
  }
  const shown = now ? [...strokes, { ...brush, points: now }] : strokes
  const colour = (how: Stroke['how']) => (how === 'flow' ? 'hsl(var(--primary))' : how === 'area' ? 'hsl(var(--warning))' : how === 'part' ? 'hsl(var(--chosen))' : how === 'eyes' ? 'hsl(var(--hand))' : 'hsl(var(--foreground))')
  return (
    <svg
      role={drawing ? 'application' : undefined}
      aria-label={drawing ? t('Paint where the picture moves') : undefined}
      width={size.width}
      height={size.height}
      viewBox={`0 0 ${size.width} ${size.height}`}
      className={drawing ? 'absolute inset-0 cursor-crosshair touch-none' : 'pointer-events-none absolute inset-0'}
      onPointerDown={(event) => {
        if (!drawing || event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        setNow([at(event)])
      }}
      onPointerMove={(event) => {
        if (!now || now.length >= MOST_POINTS) return
        const point = at(event)
        const last = now[now.length - 1]
        if (Math.hypot((point[0] - last[0]) * size.width, (point[1] - last[1]) * size.height) >= 3) setNow([...now, point])
      }}
      onPointerUp={() => {
        if (now && now.length >= 2) onStroke({ ...brush, points: now })
        setNow(null)
      }}
    >
      <defs>
        {(['flow', 'sway', 'area', 'part', 'eyes'] as const).map((how) => (
          <marker key={how} id={`motion-arrow-${how}`} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill={colour(how)} />
          </marker>
        ))}
      </defs>
      {shown.map((stroke, index) => {
        const points = stroke.points.map(([x, y]) => `${x * size.width},${y * size.height}`).join(' ')
        return (
          <g key={index} data-stroke={stroke.how}>
            <polyline points={points} fill="none" stroke={colour(stroke.how)} strokeOpacity={0.25} strokeWidth={(stroke.width / 100) * long}
              strokeLinecap="round" strokeLinejoin="round" />
            <polyline points={points} fill="none" stroke={colour(stroke.how)} strokeWidth={2} strokeDasharray={stroke.how === 'sway' ? '6 4' : stroke.how === 'area' ? '2 4' : stroke.how === 'part' ? '8 3 2 3' : stroke.how === 'eyes' ? '1 3' : undefined}
              markerEnd={`url(#motion-arrow-${stroke.how})`} markerStart={stroke.how === 'sway' ? `url(#motion-arrow-${stroke.how})` : undefined} />
          </g>
        )
      })}
    </svg>
  )
}

/** The film's size for a picture of `width` × `height` with its long side at `long` (0: its own,
 * up to 1920), never larger than the picture: as motion.rs works it out. */
export function filmSize(width: number, height: number, long: number): { width: number; height: number } {
  const own = Math.max(width, height, 1)
  const wanted = long === 0 ? Math.min(own, 1920) : Math.min(long, own)
  const scale = wanted / own
  return { width: Math.max(2, Math.round(width * scale)), height: Math.max(2, Math.round(height * scale)) }
}

function stored(): Motion {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Motion> | null
    if (kept && typeof kept === 'object') {
      const move = MOVES.some((one) => one.value === kept.move) ? kept.move! : START.move
      const within = (value: unknown, low: number, high: number, fallback: number) =>
        typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high ? Math.round(value) : fallback
      return {
        move,
        strength: within(kept.strength, 0, 100, START.strength),
        focus: within(kept.focus, 0, 100, START.focus),
        seconds: within(kept.seconds, 2, 12, START.seconds),
        fps: kept.fps === 30 ? 30 : 24,
        size: kept.size === 0 || kept.size === 720 ? kept.size : 1080,
        overlay: OVERLAYS.some((one) => one.value === kept.overlay) ? kept.overlay! : START.overlay,
        amount: within(kept.amount, 0, 100, START.amount),
        place: kept.place === 'behind' ? 'behind' : 'front',
        light: LIGHTS.some((one) => one.value === kept.light) ? kept.light! : START.light,
        glow: within(kept.glow, 0, 100, START.glow),
        part: PARTS.some((one) => one.value === kept.part) ? kept.part! : START.part,
        swing: within(kept.swing, 0, 100, START.swing),
        blink: kept.blink === true,
        glance: kept.glance === true,
      }
    }
  } catch {
    // unreadable: the start
  }
  return START
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))

function Refusal({ picture, words }: { picture: Picture | undefined; words: string }) {
  useToolBar({ seed: String(picture?.params.seed ?? ''), size: useVersionSize(picture, picture?.final), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{words}</p>
}

export function MotionStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  if (!fixing || !picture) return <Refusal picture={picture} words={t('Pick a picture and send it here from the tray.')} />
  if (picture.params.page) return <Refusal picture={picture} words={t('A whole comic page cannot be animated. Animate its pictures one at a time.')} />
  return <Filming key={`${picture.id}|${picture.final || picture.id}`} picture={picture} />
}

function Filming({ picture }: { picture: Picture }) {
  const source = picture.final || picture.id
  const [motion, setMotionState] = useState<Motion>(stored)
  const [film, setFilm] = useState('')
  const [making, setMaking] = useState(false)
  const [keeping, setKeeping] = useState(false)
  const [error, setError] = useState('')
  const [strokes, setStrokes] = useWork<Stroke[]>('motion.strokes', source, [])
  useUnkept(t('Motion has unsaved painting'), strokes.length ? JSON.stringify(strokes) : '')
  // The version's own size: a finished one is larger than the picture it was made from.
  const own = usePictureSize(source) ?? { width: Number(picture.width ?? 0), height: Number(picture.height ?? 0) }
  const [brush, setBrushState] = useState(storedBrush)
  const setBrush = (changes: Partial<ReturnType<typeof storedBrush>>) =>
    setBrushState((was) => {
      const next = { ...was, ...changes }
      localStorage.setItem(BRUSH_KEY, JSON.stringify(next))
      return next
    })
  const painting = motion.move === 'paint'
  const lights = motion.light !== 'none'
  // The strokes that count now: flow and sway for Painted, area ones while there is a light.
  const moving = motion.part !== 'none'
  const looking = motion.blink || motion.glance
  const used = strokes.filter((one) => (one.how === 'area' ? lights : one.how === 'part' ? moving : one.how === 'eyes' ? looking : painting))
  // What is still to paint before there is a film: the moving parts of Painted, the part that moves.
  const unpainted = painting && !used.some((one) => one.how === 'flow' || one.how === 'sway')
  const partless = moving && !used.some((one) => one.how === 'part')
  const eyeless = looking && !used.some((one) => one.how === 'eyes')
  // The eyes' frames the model repainted for this version (see EyesSection).
  const [made, setMade] = useState<{ closed: boolean; aside: boolean } | null>(null)
  useEffect(() => {
    let live = true
    api.motionEyesMade(picture.id, source).then((found) => live && setMade(found), () => live && setMade({ closed: false, aside: false }))
    return () => {
      live = false
    }
  }, [picture.id, source])
  const unmade = (motion.blink && !made?.closed) || (motion.glance && !made?.aside)
  const waiting = unpainted || partless || eyeless || unmade
  const drawing = painting || lights || moving || looking
  // What the brush can paint now, and what it paints: the kept choice when it is one of them.
  const brushes: { value: Stroke['how']; label: string; hint: string }[] = [
    ...(painting ? [{ value: 'flow' as const, label: t('Flows'), hint: t('Moves on along the stroke and comes round again: water, clouds, smoke') },
      { value: 'sway' as const, label: t('Sways'), hint: t('Moves back and forth along the stroke: leaves, hair, cloth') }] : []),
    ...(lights ? [{ value: 'area' as const, label: t('Light here'), hint: t('Where the light or water is, and the way it goes') }] : []),
    ...(moving ? [{ value: 'part' as const, label: t('The part'), hint: t('The part that moves on its own') }] : []),
    ...(looking ? [{ value: 'eyes' as const, label: t('The eyes'), hint: t('The eyes that blink or look aside') }] : []),
  ]
  const how: Stroke['how'] = brushes.some((one) => one.value === brush.how) ? brush.how : brushes[0]?.value ?? 'flow'
  const setMotion = (changes: Partial<Motion>) =>
    setMotionState((was) => {
      const next = { ...was, ...changes }
      localStorage.setItem(KEY, JSON.stringify(next))
      return next
    })

  // The preview: made again a moment after the move, strength, focus or length change.
  const asked = useRef(0)
  const previewed = JSON.stringify({ move: motion.move, strength: motion.strength, focus: motion.focus, seconds: motion.seconds,
    overlay: motion.overlay, amount: motion.amount, place: motion.place, light: motion.light, glow: motion.glow, part: motion.part, swing: motion.swing,
    blink: motion.blink, glance: motion.glance, made, paint: used })
  const asking = () => (used.length ? { ...motion, paint: used } : { ...motion })
  // The eye strokes as Repaint takes them: in pixels of the version.
  const eyeSpot = () => {
    const long = Math.max(own.width, own.height)
    return used.filter((one) => one.how === 'eyes').map((one) => ({
      width: (one.width / 100) * long,
      points: one.points.map(([x, y]) => [x * own.width, y * own.height] as [number, number]),
    }))
  }
  useEffect(() => {
    const number = ++asked.current
    if (waiting) {
      // Nothing painted yet: the picture is shown to paint on, with no film.
      setFilm((was) => (was && URL.revokeObjectURL(was), ''))
      setError('')
      setMaking(false)
      return
    }
    setMaking(true)
    const timer = window.setTimeout(() => {
      api.motionPreview(picture.id, source, asking()).then(
        (url) => {
          if (number !== asked.current) return URL.revokeObjectURL(url)
          setFilm((was) => {
            if (was) URL.revokeObjectURL(was)
            return url
          })
          setError('')
          setMaking(false)
        },
        (failed) => {
          if (number !== asked.current) return
          setError(said(failed))
          setMaking(false)
        },
      )
    }, 350)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewed, source])
  useEffect(() => () => setFilm((was) => (was && URL.revokeObjectURL(was), '')), [])

  const { width, height } = own
  const size = width && height ? filmSize(width, height, motion.size) : null
  const keep = async () => {
    if (keeping) return
    setKeeping(true)
    try {
      await api.motionKeep(picture.id, source, asking())
      useStore.setState({ error: '', unkept: '', kept: useStore.getState().kept + 1, notice: t('Kept as a video in Video.') })
    } catch (failed) {
      useStore.setState({ error: said(failed) })
    } finally {
      setKeeping(false)
    }
  }
  const history = useHistory({ motion, strokes }, (next) => {
    setMotion(next.motion)
    setStrokes(next.strokes)
  }, { of: source, tool: 'motion' })
  useToolBar({
    seed: String(picture.params.seed ?? ''),
    size: own.width ? `${own.width} × ${own.height}` : sizeOf(picture),
    undo: history.undo,
    redo: history.redo,
    canUndo: history.canUndo && !keeping,
    canRedo: history.canRedo && !keeping,
    keep: () => void keep(),
    canKeep: !!film && !error && !keeping && !waiting,
    keepLabel: t('Save as MP4'),
    keepHint: t('Make the full-size video and put it into Video; the picture stays as it is.'),
    close: () => useStore.getState().closeFix(),
  })

  const byDepth = BY_DEPTH.includes(motion.move)
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const compare = useCompare(!!film, { modes: ['result'] })
  const view = useCanvasView(own)
  const { scale, shown } = view
  const playing = film && !compare.held
  const hint = unpainted ? t('Draw on the moving areas, following their motion.') : partless ? t('Paint over the part that moves.') : eyeless ? t('Paint over the eyes.') : undefined
  const media = playing ? (
    <video
      key={film}
      ref={setVideo}
      src={film}
      aria-label={t('Video from a still')}
      autoPlay
      loop
      muted
      playsInline
      className="h-full w-full rounded-sm object-contain"
      style={{ imageRendering: crisp(scale) }}
    />
  ) : (
    <img src={api.imageUrl(source, 'full')} alt={t('The picture')}
      draggable={false} className="h-full w-full max-w-none object-contain" style={{ imageRendering: crisp(scale) }} />
  )
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={own} compare={compare} hint={hint} strip={film ? <PlayerBar video={video} /> : undefined}>
        {scale > 0 && (
          <div className="relative shrink-0" style={view.style}>
            {media}
            {drawing && (brush.shown || waiting) && !compare.held && (
              <StrokeLayer strokes={used} size={shown} drawing brush={{ how, width: brush.width }}
                onStroke={(stroke) => {
                  // The kind just painted stays the brush's when more kinds are offered later.
                  if (stroke.how !== brush.how) setBrush({ how: stroke.how })
                  setStrokes((was) => (was.length >= MOST_STROKES ? was : [...was, stroke]))
                }} />
            )}
          </div>
        )}
        {(making || keeping) && (
          <p role="status" className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-md bg-card/90 px-3 py-1.5 text-xs text-muted-foreground">
            {keeping ? t('Making the full-size video…') : t('Making the preview…')}</p>
        )}
      </CanvasFrame>
      <ToolPanel className="gap-4 overflow-y-auto px-3.5 py-3">
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Move')}</h3>
          <ToggleGroup value={motion.move} onValueChange={(move) => setMotion({ move })} items={MOVES} columns={3} />
          <p className="text-2xs leading-snug text-muted-foreground">{MOVES.find((one) => one.value === motion.move)?.hint}</p>
        </section>
        {drawing && (
          <section aria-label={t('Paint')} className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold">{t('Paint')}</h3>
            {brushes.length > 1 && (
              <ToggleGroup value={how} onValueChange={(chosen) => setBrush({ how: chosen })} items={brushes} columns={3} />
            )}
            <SliderField label={t('Brush')} value={brush.width} min={1} max={30} step={1} format={(value) => t('{0} px', Math.max(1, Math.round((value / 100) * Math.max(own.width, own.height))))}
              onChange={(value) => setBrush({ width: value })} />
            <div className="flex gap-1.5">
              <Button size="sm" variant="outline" disabled={used.length === 0}
                onClick={() => setStrokes((was) => was.filter((one) => one !== used[used.length - 1]))}>
                {t('Undo the last stroke')}</Button>
              <Button size="sm" variant="outline" disabled={used.length === 0} onClick={() => setStrokes([])}>{t('Clear')}</Button>
            </div>
            <SwitchField label={t('Show the strokes')} checked={brush.shown} onChange={(value) => setBrush({ shown: value })} />
            {painting && (
              <p className="text-2xs leading-snug text-muted-foreground">
                {t('Draw on the picture where it moves, the way it moves: along a river, across the clouds, down the hair. What is not painted stays still.')}</p>
            )}
            {lights && (
              <p className="text-2xs leading-snug text-muted-foreground">
                {t('Paint where the light or water is, the way it goes. With nothing painted, it is over the whole picture.')}</p>
            )}
            {moving && (
              <p className="text-2xs leading-snug text-muted-foreground">
                {t('Paint over the part that moves, a little past its edge, starting where it is held: it is cut out, and what was behind it is filled from around it.')}</p>
            )}
            {looking && (
              <p className="text-2xs leading-snug text-muted-foreground">
                {t('Paint over both eyes, a little past the lids.')}</p>
            )}
          </section>
        )}
        <SliderField label={t('Strength')} value={motion.strength} min={0} max={100} step={1} onChange={(strength) => setMotion({ strength })} />
        {byDepth && (
          <SliderField label={t('Stays still')} hint={t('Which depth does not move: 0 is the far background, 100 the nearest part.')}
            value={motion.focus} min={0} max={100} step={1} onChange={(focus) => setMotion({ focus })} />
        )}
        <SliderField label={t('Length')} value={motion.seconds} min={2} max={12} step={1} format={(value) => t('{0} s', String(value))}
          onChange={(seconds) => setMotion({ seconds })} />
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Frames a second')}</h3>
          <ToggleGroup columns={2} value={String(motion.fps) as '24' | '30'} onValueChange={(fps) => setMotion({ fps: fps === '30' ? 30 : 24 })}
            items={[{ value: '24', label: '24' }, { value: '30', label: '30' }]} />
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Video size')}</h3>
          <ToggleGroup columns={3} value={String(motion.size) as '720' | '1080' | '0'} onValueChange={(value) => setMotion({ size: value === '0' ? 0 : value === '720' ? 720 : 1080 })}
            items={[{ value: '720', label: '720' }, { value: '1080', label: '1080' }, { value: '0', label: t('Full'), hint: t('The picture\'s own size, up to 1920 on the long side') }]} />
          {size && (
            <dl data-video-facts className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs tabular-nums">
              <dt className="text-muted-foreground">{t('Source')}</dt>
              <dd>{t('{0} × {1}', own.width, own.height)}</dd>
              <dt className="text-muted-foreground">{t('Video')}</dt>
              <dd>{t('{0} × {1} · {2} fps · {3} s', size.width, size.height, motion.fps, motion.seconds)}</dd>
            </dl>
          )}
        </section>
        <section aria-label={t('Particles')} className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Particles')}</h3>
          <ToggleGroup value={motion.overlay} onValueChange={(overlay) => setMotion({ overlay })} items={OVERLAYS} columns={3} />
        </section>
        {motion.overlay !== 'none' && (
          <>
            <SliderField label={t('How many')} value={motion.amount} min={0} max={100} step={1} onChange={(amount) => setMotion({ amount })} />
            {byDepth && (
              <section className="flex flex-col gap-2">
                <ToggleGroup columns={2} value={motion.place} onValueChange={(place) => setMotion({ place })}
                  items={[{ value: 'front', label: t('In front'), hint: t('Over the whole picture') },
                    { value: 'behind', label: t('Behind'), hint: t('Hidden by what is nearer than the depth that stays still') }]} />
              </section>
            )}
          </>
        )}
        <section aria-label={t('Light and water')} className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Light and water')}</h3>
          <ToggleGroup value={motion.light} onValueChange={(light) => setMotion({ light })} items={LIGHTS} columns={3} />
          {lights && (
            <>
              <p className="text-2xs leading-snug text-muted-foreground">{LIGHTS.find((one) => one.value === motion.light)?.hint}</p>
              <SliderField label={t('Strength of the light')} value={motion.glow} min={0} max={100} step={1} onChange={(glow) => setMotion({ glow })} />
            </>
          )}
        </section>
        <section aria-label={t('A part that moves')} className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('A part that moves')}</h3>
          <ToggleGroup value={motion.part} onValueChange={(part) => setMotion({ part })} items={PARTS} columns={3} />
          {moving && (
            <>
              <p className="text-2xs leading-snug text-muted-foreground">{PARTS.find((one) => one.value === motion.part)?.hint}</p>
              <SliderField label={t('How much it moves')} value={motion.swing} min={0} max={100} step={1} onChange={(swing) => setMotion({ swing })} />
            </>
          )}
        </section>
        <EyesSection of={source} motion={motion} setMotion={setMotion} made={made} eyeless={eyeless} spot={eyeSpot} size={{ width, height }}
          box={eyeBox(used.filter((one) => one.how === 'eyes'), width, height)}
          keep={async (variant, which) => {
            await api.motionEyes(picture.id, source, variant, which)
            setMade((was) => ({ closed: false, aside: false, ...was, [which]: true }))
          }} />
        {error && !unmade && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <p className="text-2xs leading-snug text-muted-foreground">
          {t('The video loops: its last frame leads into its first. The preview is smaller and slower; Save as MP4 makes the full size.')}</p>
        {byDepth && (
          <p className="text-2xs leading-snug text-muted-foreground">
            {t('The depth is worked out once by the depth reader and kept; what a near part uncovers is filled from what lies around it.')}</p>
        )}
      </ToolPanel>
    </div>
  )
}

/** A tile showing only `box` (shares) of the picture at `url`, in its own proportions. */
function closeUp(url: string, box: [number, number, number, number], size: { width: number; height: number }): React.CSSProperties {
  const [x0, y0, x1, y1] = box
  const [bw, bh] = [x1 - x0, y1 - y0]
  const at = (start: number, span: number) => (span >= 1 ? 0 : (start / (1 - span)) * 100)
  return {
    aspectRatio: `${Math.max(bw * size.width, 1)} / ${Math.max(bh * size.height, 1)}`,
    backgroundImage: `url("${url}")`,
    backgroundSize: `${100 / bw}% ${100 / bh}%`,
    backgroundPosition: `${at(x0, bw)}% ${at(y0, bh)}%`,
  }
}

const EYES: { which: 'closed' | 'aside'; prompt: string; make: string; again: string; ready: string }[] = [
  { which: 'closed', prompt: 'closed eyes', make: t('Make the closed eyes'), again: t('Make the closed eyes again'), ready: t('The closed eyes are made.') },
  { which: 'aside', prompt: 'looking to the side', make: t('Make the eyes that look aside'), again: t('Make the eyes that look aside again'), ready: t('The eyes that look aside are made.') },
]

/** Eyes that blink and look aside: each from a frame the model repaints over the painted eyes
 * (Repaint's job, a few variants); the one chosen is kept beside the version for every film. */
/** Where the eyes are painted, in shares, with a margin: the close-up the variants are shown in. */
function eyeBox(eyes: Stroke[], width: number, height: number): [number, number, number, number] {
  const long = Math.max(width, height, 1)
  let [x0, y0, x1, y1] = [1, 1, 0, 0]
  for (const stroke of eyes) {
    const rx = ((stroke.width / 200) * long) / Math.max(width, 1)
    const ry = ((stroke.width / 200) * long) / Math.max(height, 1)
    for (const [x, y] of stroke.points) {
      x0 = Math.min(x0, x - rx)
      y0 = Math.min(y0, y - ry)
      x1 = Math.max(x1, x + rx)
      y1 = Math.max(y1, y + ry)
    }
  }
  if (x1 <= x0 || y1 <= y0) return [0, 0, 1, 1]
  const [mx, my] = [(x1 - x0) * 0.25, (y1 - y0) * 0.25]
  return [Math.max(0, x0 - mx), Math.max(0, y0 - my), Math.min(1, x1 + mx), Math.min(1, y1 + my)]
}

function EyesSection({ of, motion, setMotion, made, eyeless, spot, keep, box, size }: {
  /** The version the eyes are of. */
  of: string
  box: [number, number, number, number]
  size: { width: number; height: number }
  motion: Motion
  setMotion: (changes: Partial<Motion>) => void
  made: { closed: boolean; aside: boolean } | null
  eyeless: boolean
  spot: () => { width: number; points: [number, number][] }[]
  keep: (variant: string, which: 'closed' | 'aside') => Promise<void>
}) {
  const jobs = useStore((state) => state.jobs)
  const [asked, setAsked] = useWork<{ which: 'closed' | 'aside'; job: string; before: string } | null>('motion.eyes', of, null)
  const [chosen, setChosen] = useWork('motion.chosen', of, '')
  const job = asked ? jobs.find((entry) => entry.id === asked.job) : undefined
  const running = job?.state === 'waiting' || job?.state === 'running'
  // A job that came to nothing leaves the variants of the one before.
  const before = cameToNothing(job) ? jobs.find((entry) => entry.id === asked?.before) : undefined
  const variants = (before ?? job)?.pictures ?? []
  const wanted = EYES.filter((one) => (one.which === 'closed' ? motion.blink : motion.glance))
  const make = async (which: 'closed' | 'aside', prompt: string) => {
    const id = await useStore.getState().repaint(spot(), prompt, 0.75, 4, { soft: true })
    if (id) {
      const former = cameToNothing(job) ? asked?.before : asked?.job
      setAsked({ which, job: id, before: (asked?.which === which && former) || '' })
      setChosen('')
    }
  }
  return (
    <section aria-label={t('Eyes')} className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold">{t('Eyes')}</h3>
      <SwitchField label={t('Blink')} checked={motion.blink} onChange={(blink) => setMotion({ blink })} />
      <SwitchField label={t('Look aside')} checked={motion.glance} onChange={(glance) => setMotion({ glance })} />
      {wanted.length > 0 && (
        <p className="text-2xs leading-snug text-muted-foreground">
          {t('The model repaints the eyes once, closed or looking aside, and the video shows that now and then. Pick the variant that matches the face best.')}</p>
      )}
      {wanted.map((one) => (
        <div key={one.which} className="flex flex-col gap-1.5">
          {made?.[one.which] && <p className="text-2xs text-muted-foreground">{one.ready}</p>}
          <Button size="sm" variant={made?.[one.which] ? 'outline' : 'default'} disabled={eyeless || running || made === null}
            onClick={() => void make(one.which, one.prompt)}>
            {made?.[one.which] ? one.again : one.make}</Button>
          {asked?.which === one.which && job && (
            <>
              {running && <p role="status" className="text-2xs text-muted-foreground">{t('Repainting the eyes: {0} of {1}', String(job.done), String(job.total))}</p>}
              {job.state === 'failed' && <p role="alert" className="text-2xs text-destructive">{job.error}</p>}
              {variants.length > 0 && (
                <div className="grid grid-cols-2 gap-1">
                  {variants.map((id, index) => (
                    <button key={id} type="button" aria-label={t('Use these eyes: variant {0}', String(index + 1))} aria-pressed={chosen === id}
                      onClick={() => {
                        setChosen(id)
                        void keep(id, one.which).catch((failed) => useStore.setState({ error: said(failed) }))
                      }}
                      className={cn('overflow-hidden rounded-sm border border-input', chosen === id && 'ring-[3px] ring-chosen')}
                      style={closeUp(api.imageUrl(id, 'full'), box, size)} />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      ))}
    </section>
  )
}

