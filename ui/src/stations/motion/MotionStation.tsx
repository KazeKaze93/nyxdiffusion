import { useEffect, useRef, useState } from 'react'

import { api } from '@/api'
import { SliderField, ToggleGroup } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { sizeOf, useToolBar } from '@/lib/toolbar'
import { useStore } from '@/store'
import type { Picture } from '@/types'

/* Motion, a tool of Fix (ROADMAP 6c, iteration 31): a looping film made from the still with no
 * model. The camera moves over the picture cut into layers by its depth (Push in, Orbit, Sway),
 * or pans and zooms over it whole. The server makes a small film to loop as the preview
 * (motion.rs, by the app's own ffmpeg); Keep makes it at its size and keeps it as a film of its
 * own, which the Video station shows. */

export type Move = 'push' | 'orbit' | 'sway' | 'zoom' | 'pan'
export type Overlay = 'none' | 'snow' | 'rain' | 'petals' | 'embers' | 'dust'
export type Motion = {
  move: Move; strength: number; focus: number; seconds: number; fps: 24 | 30; size: 0 | 720 | 1080
  overlay: Overlay; amount: number; place: 'front' | 'behind'
}

export const START: Motion = { move: 'push', strength: 50, focus: 70, seconds: 6, fps: 24, size: 1080, overlay: 'none', amount: 50, place: 'front' }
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
]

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
      }
    }
  } catch {
    // unreadable: the start
  }
  return START
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))

function Refusal({ picture, words }: { picture: Picture | undefined; words: string }) {
  useToolBar({ seed: String(picture?.params.seed ?? ''), size: sizeOf(picture), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{words}</p>
}

export function MotionStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  if (!fixing || !picture) return <Refusal picture={picture} words={t('Pick a picture and send it here from the tray.')} />
  if (picture.params.page) return <Refusal picture={picture} words={t('A comic page is not filmed whole: film its pictures one by one.')} />
  return <Filming key={`${picture.id}|${picture.final || picture.id}`} picture={picture} />
}

function Filming({ picture }: { picture: Picture }) {
  const source = picture.final || picture.id
  const [motion, setMotionState] = useState<Motion>(stored)
  const [film, setFilm] = useState('')
  const [making, setMaking] = useState(false)
  const [keeping, setKeeping] = useState(false)
  const [error, setError] = useState('')
  const setMotion = (changes: Partial<Motion>) =>
    setMotionState((was) => {
      const next = { ...was, ...changes }
      localStorage.setItem(KEY, JSON.stringify(next))
      return next
    })

  // The preview: made again a moment after the move, strength, focus or length change.
  const asked = useRef(0)
  const previewed = JSON.stringify({ move: motion.move, strength: motion.strength, focus: motion.focus, seconds: motion.seconds,
    overlay: motion.overlay, amount: motion.amount, place: motion.place })
  useEffect(() => {
    const number = ++asked.current
    setMaking(true)
    const timer = window.setTimeout(() => {
      api.motionPreview(picture.id, source, { ...motion }).then(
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

  const width = Number(picture.width ?? 0)
  const height = Number(picture.height ?? 0)
  const size = width && height ? filmSize(width, height, motion.size) : null
  const keep = async () => {
    if (keeping) return
    setKeeping(true)
    try {
      await api.motionKeep(picture.id, source, motion)
      useStore.setState({ error: '', notice: t('Kept as a film: it is in the Video station.') })
    } catch (failed) {
      useStore.setState({ error: said(failed) })
    } finally {
      setKeeping(false)
    }
  }
  useToolBar({
    seed: String(picture.params.seed ?? ''),
    size: size ? `${size.width} × ${size.height}` : sizeOf(picture),
    keep: () => void keep(),
    canKeep: !!film && !error && !keeping,
    keepHint: t('Keep this film: the Video station shows it; the picture stays as it is'),
    close: () => useStore.getState().closeFix(),
  })

  const byDepth = BY_DEPTH.includes(motion.move)
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center bg-canvas p-4">
        {film ? (
          <video
            key={film}
            src={film}
            aria-label={t('The film from the still')}
            autoPlay
            loop
            muted
            playsInline
            className="max-h-full max-w-full rounded-sm object-contain"
          />
        ) : (
          <img src={api.imageUrl(source, 'full')} alt={t('The picture')} className="max-h-full max-w-full object-contain opacity-60" />
        )}
        {(making || keeping) && (
          <p role="status" className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-md bg-card/90 px-3 py-1.5 text-xs text-muted-foreground">
            {keeping ? t('Making the film at its size…') : t('Making the preview…')}</p>
        )}
      </div>
      <aside className="scroll-thin flex w-[320px] shrink-0 flex-col gap-4 overflow-y-auto border-l bg-card px-3.5 py-3">
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Move')}</h3>
          <ToggleGroup value={motion.move} onValueChange={(move) => setMotion({ move })} items={MOVES} className="flex-wrap" />
          <p className="text-[11px] leading-snug text-muted-foreground">{MOVES.find((one) => one.value === motion.move)?.hint}</p>
        </section>
        <SliderField label={t('Strength')} value={motion.strength} min={0} max={100} step={1} onChange={(strength) => setMotion({ strength })} />
        {byDepth && (
          <SliderField label={t('Stays still')} hint={t('Which depth does not move: 0 is the far background, 100 the nearest part.')}
            value={motion.focus} min={0} max={100} step={1} onChange={(focus) => setMotion({ focus })} />
        )}
        <SliderField label={t('Length')} value={motion.seconds} min={2} max={12} step={1} format={(value) => t('{0} s', String(value))}
          onChange={(seconds) => setMotion({ seconds })} />
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Frames a second')}</h3>
          <ToggleGroup value={String(motion.fps) as '24' | '30'} onValueChange={(fps) => setMotion({ fps: fps === '30' ? 30 : 24 })}
            items={[{ value: '24', label: '24' }, { value: '30', label: '30' }]} />
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Size of the film')}</h3>
          <ToggleGroup value={String(motion.size) as '720' | '1080' | '0'} onValueChange={(value) => setMotion({ size: value === '0' ? 0 : value === '720' ? 720 : 1080 })}
            items={[{ value: '720', label: '720' }, { value: '1080', label: '1080' }, { value: '0', label: t('Full'), hint: t('The picture\'s own size, up to 1920 on the long side') }]} />
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Particles')}</h3>
          <ToggleGroup value={motion.overlay} onValueChange={(overlay) => setMotion({ overlay })} items={OVERLAYS} className="flex-wrap" />
        </section>
        {motion.overlay !== 'none' && (
          <>
            <SliderField label={t('How many')} value={motion.amount} min={0} max={100} step={1} onChange={(amount) => setMotion({ amount })} />
            {byDepth && (
              <section className="flex flex-col gap-2">
                <ToggleGroup value={motion.place} onValueChange={(place) => setMotion({ place })}
                  items={[{ value: 'front', label: t('In front'), hint: t('Over the whole picture') },
                    { value: 'behind', label: t('Behind'), hint: t('Hidden by what is nearer than the depth that stays still') }]} />
              </section>
            )}
          </>
        )}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <p className="text-[11px] leading-snug text-muted-foreground">
          {t('The film loops: its last frame leads into its first. The preview is small and slower; Keep makes it at its size as an MP4.')}</p>
        {byDepth && (
          <p className="text-[11px] leading-snug text-muted-foreground">
            {t('The depth is worked out once by the depth reader and kept; what a near part uncovers is filled from what lies around it.')}</p>
        )}
      </aside>
    </div>
  )
}
