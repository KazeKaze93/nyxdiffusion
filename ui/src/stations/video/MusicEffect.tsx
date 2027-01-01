import { useEffect, useRef, useState } from 'react'
import { api } from '@/api'
import { SliderField, ToggleGroup } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { clipStarts } from '@/lib/subtitles'
import type { FilmEdit, MusicEffect, MusicSeen } from '@/types'

const USUAL: Omit<MusicEffect, 'kind'> = { follows: 'beat', strength: 0.5 }

/** The music under the film and what its effect does there, asked again a moment after a change. */
export function useMusicSeen(edit: FilmEdit): MusicSeen | null {
  const [seen, setSeen] = useState<MusicSeen | null>(null)
  // Only what changes the drawing: a title typed or a volume moved asks for nothing.
  const { clips, music } = edit
  const asked = music && clips.length ? JSON.stringify({ clips, music: { id: music.id, volume: 1, fade: music.fade, effect: music.effect ?? null } }) : ''
  useEffect(() => {
    if (!asked) return setSeen(null)
    let gone = false
    const timer = window.setTimeout(() => {
      api.editMusic(JSON.parse(asked) as FilmEdit).then((answer) => !gone && setSeen(answer), () => !gone && setSeen(null))
    }, 250)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [asked])
  return seen
}

/** What keeps the effect from showing at all, in words; '' when it shows. */
function nothing(effect: MusicEffect, seen: MusicSeen): string {
  if (effect.follows === 'beat' && !seen.drive.length) return t('No clear beat is heard in this music. Let the effect follow the loudness.')
  if (effect.strength > 0 && Math.max(0, ...seen.drive) < 0.02) return t('The music under this video stays equally loud: there is nothing for the effect to follow.')
  return ''
}

/** The effect of the picture to the music: which, what it follows, how strong. */
export function MusicEffectFields({ effect, seen, onChange }: { effect: MusicEffect | undefined; seen: MusicSeen | null; onChange: (effect: MusicEffect | undefined) => void }) {
  // Taken off and put back, it is as it was set.
  const last = useRef(effect ?? { ...USUAL, kind: 'zoom' as const })
  if (effect) last.current = effect
  const why = effect && seen ? nothing(effect, seen) : ''
  return (
    <>
      <div className="flex flex-col items-start gap-1.5">
        <span className="text-xs text-muted-foreground">{t('Effect to the music')}</span>
        <ToggleGroup label={t('Effect to the music')} value={effect?.kind ?? 'none'} className="flex-wrap"
          onValueChange={(kind) => onChange(kind === 'none' ? undefined : { ...last.current, kind })}
          items={[{ value: 'none', label: t('None') }, { value: 'zoom', label: t('Zoom closer'), hint: t('The picture comes nearer and goes back') },
            { value: 'flash', label: t('Flash'), hint: t('The picture gets lighter for a moment') }, { value: 'split', label: t('RGB split'), hint: t('Red and blue part to the sides') }]} />
      </div>
      {effect && (
        <>
          <div className="flex flex-col items-start gap-1.5">
            <span className="text-xs text-muted-foreground">{t('Effect follows')}</span>
            <ToggleGroup label={t('Effect follows')} value={effect.follows} onValueChange={(follows) => onChange({ ...effect, follows })}
              items={[{ value: 'beat', label: t('the beat') }, { value: 'loudness', label: t('the loudness') }]} />
          </div>
          {why && <p role="status" className="text-2xs text-warning">{why}</p>}
          <SliderField label={t('Effect strength')} value={effect.strength} min={0} max={1} step={0.05} format={(value) => `${Math.round(value * 100)}%`}
            onChange={(strength) => onChange({ ...effect, strength })} />
          {effect.kind === 'flash' && <p className="text-2xs text-muted-foreground">{t('Never more than three flashes a second and never to full white: this is safe for the eyes.')}</p>}
        </>
      )}
    </>
  )
}

const WIDE = 1000
const TALL = 48
const BARS = 250

/** The music under the clips over the time of the film, and in blue where and how strongly the picture moves to it. */
export function MusicLane({ edit, seen, total }: { edit: FilmEdit; seen: MusicSeen; total: number }) {
  const effect = edit.music?.effect
  const each = seen.wave.length / BARS
  const bars = Array.from({ length: BARS }, (_, i) => Math.max(...seen.wave.slice(Math.floor(i * each), Math.floor((i + 1) * each))))
  const shows = effect && !nothing(effect, seen)
  const line = seen.drive.map((value, i) => `L${((i + 0.5) / seen.drive.length) * WIDE} ${TALL - value * (TALL - 3)}`).join(' ')
  const said = !effect ? t('Music')
    : !shows ? (effect.follows === 'beat' && !seen.drive.length ? t('Music: no beat is found') : t('Music: the effect does nothing here'))
      : seen.tempo ? t('Music, {0} beats a minute. Blue shows where and how strongly the effect works.', seen.tempo)
        : t('Music. Blue shows where and how strongly the effect works.')
  return (
    <figure aria-label={said} data-music-lane className="flex flex-col gap-1">
      <figcaption className="text-2xs text-muted-foreground">{said}</figcaption>
      <div className="relative h-12 overflow-hidden rounded-md border">
        <svg viewBox={`0 0 ${WIDE} ${TALL}`} preserveAspectRatio="none" className="block size-full" aria-hidden>
          {bars.map((loud, i) => {
            const height = loud > 0 ? Math.max(1, loud * (TALL - 10)) : 0
            return <rect key={i} x={i * 4} y={(TALL - height) / 2} width={2.4} height={height} className="fill-muted-foreground/45" />
          })}
          {shows && <path data-drive d={`M0 ${TALL} ${line} L${WIDE} ${TALL} Z`} className="fill-ring/35 stroke-ring" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />}
        </svg>
        {total > 0 && clipStarts(edit.clips).map((start, i) => (
          <span key={i} className={`absolute inset-y-0 pl-1 text-2xs text-muted-foreground ${i ? 'border-l border-dashed border-foreground/50' : ''}`} style={{ left: `${(start / total) * 100}%` }}>
            {i + 1}
          </span>
        ))}
      </div>
    </figure>
  )
}
