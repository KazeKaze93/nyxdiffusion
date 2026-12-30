import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { ChevronRight, Download, MicVocal, Pause, Play, Trash2, Volume2, VolumeX } from 'lucide-react'

import { api } from '@/api'
import { FOCUS } from '@/components/ui/button'
import { Slider } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { MadeActions, MadeWords } from '@/components/MadeWith'
import { paramsOf, soundParameters } from '@/lib/made'
import type { Picture, Sheet } from '@/types'

/* The sounds under each other: their waves on one scale of time, and one player for all of them.
 * The picture kept of a sound is its loudness over time (nyxdiffusion/audio.py `waveform`,
 * app/server/src/sound_import.rs): the wave is read back from it and drawn in the theme's colours. */

const BARS = 220

/** The loudness of a sound in BARS steps, 0 to 1, read from its picture. */
function readWave(picture: HTMLImageElement): number[] {
  const { naturalWidth: wide, naturalHeight: tall } = picture
  const canvas = document.createElement('canvas')
  canvas.width = wide
  canvas.height = tall
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context || !wide || !tall) return []
  context.drawImage(picture, 0, 0)
  const { data } = context.getImageData(0, 0, wide, tall)
  const middle = tall / 2
  const reach = (x: number) => {
    let y = 0
    while (y < middle && data[(y * wide + x) * 4] < 130) y += 1
    return (middle - y) / middle
  }
  return Array.from({ length: BARS }, (_, bar) => {
    const from = Math.floor((bar * wide) / BARS)
    const to = Math.max(from + 1, Math.floor(((bar + 1) * wide) / BARS))
    let most = 0
    for (let x = from; x < to; x += 1) most = Math.max(most, reach(x))
    return most
  })
}

const known = new Map<string, number[]>()

function useWave(id: string) {
  const [wave, setWave] = useState(() => known.get(id) ?? null)
  useEffect(() => {
    if (known.has(id)) return
    let live = true
    const picture = new Image()
    picture.onload = () => {
      const read = readWave(picture)
      known.set(id, read)
      if (live) setWave(read)
    }
    picture.src = api.imageUrl(id, 'full')
    return () => {
      live = false
    }
  }, [id])
  return wave
}

function Bars({ wave, className }: { wave: number[]; className: string }) {
  const path = wave.map((loud, bar) => {
    const half = Math.max(0.6, loud * 48)
    return `M${bar + 0.2} ${50 - half}h.6v${half * 2}h-.6z`
  }).join('')
  return (
    <svg viewBox={`0 0 ${BARS} 100`} preserveAspectRatio="none" className={cn('absolute inset-0 size-full fill-current', className)} aria-hidden>
      <path d={path} />
    </svg>
  )
}

/** The name of a ready voice: F1 is the first of the women's, af_heart a woman called Heart. */
export const readyVoice = (id: string) => {
  const [, whose, name] = /^[a-z]([fm])_(\w+)$/.exec(id) ?? []
  if (name) {
    const called = name[0].toUpperCase() + name.slice(1)
    return whose === 'f' ? t('{0}, female', called) : t('{0}, male', called)
  }
  if (id === 'voice_1' || id === 'voice_2') return id === 'voice_1' ? t('Female') : t('Male')
  const [, kind, number] = /^([FM])(\d+)$/.exec(id) ?? []
  return !kind ? id[0].toUpperCase() + id.slice(1).replace('_', ' ') : kind === 'F' ? t('Female {0}', number) : t('Male {0}', number)
}

/** Seconds as a player shows them: 0:23. */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

/** The marks of a scale this long: no more than seven, at round numbers. */
export function marksOf(longest: number) {
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300].find((one) => longest / one <= 6) ?? 600
  return Array.from({ length: Math.floor(longest / step) + 1 }, (_, at) => at * step)
}

const VOLUME_KEY = 'nyxdiffusion.audio.volume'
function storedVolume() {
  const kept = Number(localStorage.getItem(VOLUME_KEY) ?? 1)
  return kept >= 0 && kept <= 1 ? kept : 1
}

export interface SoundPlayer {
  element: RefObject<HTMLAudioElement | null>
  /** The sound in the player, '' for none yet. */
  id: string
  playing: boolean
  at: number
  volume: number
  setVolume: (volume: number) => void
  toggle: (id: string) => void
  /** Go to a moment of a sound, in seconds; one that is not in the player starts playing there. */
  seek: (id: string, at: number) => void
  /** Let go of the sound in the player: it is no longer there. */
  empty: () => void
}

/** The one player of the station: starting a sound stops the one before. */
export function useSoundPlayer(): SoundPlayer {
  const element = useRef<HTMLAudioElement>(null)
  const [id, setId] = useState('')
  const [playing, setPlaying] = useState(false)
  const [at, setAt] = useState(0)
  const [volume, setVolumeState] = useState(storedVolume)
  useEffect(() => {
    const audio = element.current
    if (!audio) return
    const on = () => setPlaying(true)
    const off = () => setPlaying(false)
    const over = () => {
      setPlaying(false)
      setAt(0)
    }
    audio.addEventListener('play', on)
    audio.addEventListener('pause', off)
    audio.addEventListener('ended', over)
    return () => {
      audio.pause()
      audio.removeEventListener('play', on)
      audio.removeEventListener('pause', off)
      audio.removeEventListener('ended', over)
    }
  }, [])
  // The place moves with the picture of the screen, not four times a second.
  useEffect(() => {
    if (!playing) return
    let frame = 0
    const follow = () => {
      setAt(element.current?.currentTime ?? 0)
      frame = requestAnimationFrame(follow)
    }
    frame = requestAnimationFrame(follow)
    return () => cancelAnimationFrame(frame)
  }, [playing])
  useEffect(() => {
    if (element.current) element.current.volume = volume
  }, [volume])
  const start = useCallback((next: string, from: number) => {
    const audio = element.current
    if (!audio) return
    audio.src = api.soundUrl(next)
    audio.currentTime = from
    setId(next)
    setAt(from)
    void audio.play().catch(() => undefined)
  }, [])
  return {
    element, id, playing, at, volume,
    setVolume: (next) => {
      localStorage.setItem(VOLUME_KEY, String(next))
      setVolumeState(next)
    },
    toggle: (next) => {
      const audio = element.current
      if (!audio) return
      if (next !== id) start(next, 0)
      else if (audio.paused) void audio.play().catch(() => undefined)
      else audio.pause()
    },
    empty: () => {
      element.current?.pause()
      element.current?.removeAttribute('src')
      element.current?.load()
      setId('')
      setAt(0)
    },
    seek: (next, to) => {
      if (next !== id) start(next, to)
      else if (element.current) {
        element.current.currentTime = to
        setAt(to)
      }
    },
  }
}

export function Volume({ player }: { player: SoundPlayer }) {
  const Sign = player.volume === 0 ? VolumeX : Volume2
  return (
    <div className="flex items-center gap-2" title={t('Volume')}>
      <Sign className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <Slider label={t('Volume')} className="w-24" value={[player.volume]} min={0} max={1} step={0.05} onValueChange={([volume]) => player.setVolume(volume)} />
    </div>
  )
}

/** A sound, or a film with its sound, in a list to choose from. */
export function soundTitle(one: Picture) {
  const words = String(one.params.prompt ?? '')
  const short = words.length > 36 ? `${words.slice(0, 36)}…` : words
  if (one.video) return short ? t('Video: {0}', short) : t('Edited video')
  if (one.params.imported) return t('File: {0}', short)
  return `${short} · ${t('seed')} ${one.params.seed ?? ''}`
}

/** The name a sound goes by: the file it came from, or its seed. */
const nameOf = (sound: Picture) => (sound.params.imported ? String(sound.params.imported) : String(sound.params.seed ?? ''))

/** What a sound is called where it stands alone. */
export const soundName = (sound: Picture) => (sound.params.imported ? t('Sound {0}', String(sound.params.imported)) : t('Sound of seed {0}', String(sound.params.seed ?? '')))

const GRID = 'grid grid-cols-[2.25rem_6rem_minmax(0,1fr)_5.5rem_6.5rem] items-center gap-3 px-4 max-[1100px]:grid-cols-[2.25rem_4.5rem_minmax(0,1fr)_5.5rem_6.5rem] max-[1100px]:gap-2'
const ROW_BUTTON = 'flex size-8 items-center justify-center rounded-md outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** How a sound is deleted from its row: the button, and Delete on it. */
export interface SoundDeleting {
  remove: (one: Picture, title: string) => void
  onKey: (event: KeyboardEvent, one: Picture, title: string) => void
}

function SoundRow({ sound, longest, tall, player, onVoice, deleting }: { sound: Picture; longest: number; tall: boolean; player: SoundPlayer; onVoice?: (sound: Picture) => void; deleting: SoundDeleting }) {
  const wave = useWave(sound.id)
  const seconds = sound.audio?.seconds ?? 0
  const current = player.id === sound.id
  const at = current ? Math.min(player.at, seconds) : 0
  const imported = sound.params.imported ? String(sound.params.imported) : ''
  const name = soundName(sound)
  const track = useRef<HTMLDivElement>(null)
  const share = seconds ? (at / seconds) * 100 : 0
  const from = (x: number) => {
    const box = track.current?.getBoundingClientRect()
    if (box?.width) player.seek(sound.id, Math.min(1, Math.max(0, (x - box.left) / box.width)) * seconds)
  }
  const Sign = current && player.playing ? Pause : Play
  return (
    <li data-sound={sound.id} aria-label={name} onKeyDown={(event) => deleting.onKey(event, sound, name)} aria-current={current || undefined} className={cn(GRID, 'border-b', tall ? 'py-2' : 'py-1', current && 'bg-selected shadow-[inset_3px_0_0_hsl(var(--chosen))]')}>
      <button type="button" aria-label={current && player.playing ? t('Pause') : t('Play')} onClick={() => player.toggle(sound.id)}
        className={cn('flex size-9 items-center justify-center rounded-full border outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
          current && player.playing ? 'border-chosen bg-chosen text-chosen-foreground' : 'border-input hover:bg-accent')}>
        <Sign className="size-4" aria-hidden />
      </button>
      <span className="truncate text-sm tabular-nums" title={imported || name}>{nameOf(sound)}</span>
      <div className={tall ? 'h-16' : 'h-11'}>
        <div
          ref={track}
          role="slider"
          tabIndex={0}
          aria-label={t('Place in the sound')}
          aria-valuemin={0}
          aria-valuemax={Math.round(seconds)}
          aria-valuenow={Math.round(at)}
          aria-valuetext={clock(at)}
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            from(event.clientX)
          }}
          onPointerMove={(event) => event.currentTarget.hasPointerCapture(event.pointerId) && from(event.clientX)}
          onKeyDown={(event) => {
            const step = { ArrowLeft: -5, ArrowRight: 5 }[event.key]
            if (event.key === ' ') {
              event.preventDefault()
              player.toggle(sound.id)
            }
            if (!step) return
            event.preventDefault()
            player.seek(sound.id, Math.min(seconds, Math.max(0, at + step)))
          }}
          className="relative h-full cursor-pointer rounded-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          style={{ width: `${longest && seconds ? Math.max(1, (seconds / longest) * 100) : 100}%` }}
        >
          {wave && <Bars wave={wave} className="text-muted-foreground" />}
          {wave && current && (
            <span className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - share}% 0 0)` }}>
              <Bars wave={wave} className="bg-selected text-chosen" />
            </span>
          )}
          {current && <span className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground" style={{ left: `${share}%` }} />}
        </div>
      </div>
      <span className="text-right text-xs tabular-nums text-muted-foreground" title={t('{0} s', seconds.toFixed(1))}>{current ? `${clock(at)} / ${clock(seconds)}` : clock(seconds)}</span>
      <div className="flex justify-end">
        {onVoice && (
          <button type="button" aria-label={t('Speak in this voice')} title={t('Speak in this voice')} onClick={() => onVoice(sound)} className={ROW_BUTTON}>
            <MicVocal className="size-4" aria-hidden />
          </button>
        )}
      <a href={api.soundUrl(sound.id)} download={imported ? `${imported.replace(/\.[^.]*$/, '')}.flac` : `sound-${sound.params.seed ?? ''}.flac`}
        aria-label={t('Save the file')} title={t('Save the file')}
        className={ROW_BUTTON}>
        <Download className="size-4" aria-hidden />
      </a>
        <button type="button" aria-label={t('Delete the sound')} title={t('Delete the sound (Delete key)')} onClick={() => deleting.remove(sound, name)} className={cn(ROW_BUTTON, 'ml-2 text-destructive')}>
          <Trash2 className="size-4" aria-hidden />
        </button>
      </div>
    </li>
  )
}

const ACTION = 'inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground [&>svg]:size-3.5'

/** What the sounds of a batch were made with, and what is done with it. */
function SoundFacts({ sound, onUse, why }: { sound: Picture; onUse: () => void; why: string }) {
  const { prompt, lyrics, model, steps, seconds, bpm, key, meter, language } = paramsOf(sound)
  const facts: [string, unknown][] = [
    [t('Model'), model], [t('Steps'), steps], [t('Duration'), seconds && t('{0} s', seconds)],
    [t('Beats per minute'), bpm], [t('Key'), key], [t('Beats per bar'), meter], [t('Language'), language],
  ]
  return (
    <div className="flex flex-col gap-3 pb-2 pl-4 pt-2">
      <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
        {facts.filter(([, value]) => value).map(([name, value]) => (
          <div key={name} className="min-w-0">
            <dt className="text-2xs text-muted-foreground">{name}</dt>
            <dd className="select-text break-words tabular-nums">{String(value)}</dd>
          </div>
        ))}
      </dl>
      {prompt && <MadeWords label={lyrics ? t('Music style') : t('Text')} words={prompt} className="max-w-prose" />}
      {lyrics && <MadeWords label={t('Words of the song')} words={lyrics} className="max-w-prose" />}
      <div className="flex flex-wrap gap-2">
        <MadeActions row={ACTION} text={() => soundParameters(sound)} onUse={onUse} why={why} />
      </div>
      {why && <p className="text-xs text-muted-foreground">{why}</p>}
    </div>
  )
}

/** The sounds of one batch, the longest as wide as the scale over them. */
export function SoundBatch({ sheet, newest, player, onVoice, voiceOf, deleting, onUse, whyNotUse }: {
  sheet: Sheet
  newest: boolean
  player: SoundPlayer
  deleting: SoundDeleting
  /** Take the voice of a sound for the next text; left out where nothing can speak. */
  onVoice?: (sound: Picture) => void
  /** The title of the sound another one took its voice from. */
  voiceOf?: (id: string) => string
  /** Take the words and settings of a sound into the form; `whyNotUse` says what is in the way. */
  onUse: (sound: Picture) => void
  whyNotUse: (sound: Picture) => string
}) {
  const [open, setOpen] = useState(false)
  const first = sheet.pictures[0]
  const { voice, sample, speaker } = (sheet.pictures[0]?.params ?? {}) as { voice?: string; sample?: string; speaker?: string }
  const said = [speaker && t('Voice: {0}', readyVoice(speaker)), sample && (voiceOf?.(sample) ? t('Voice from: {0}', voiceOf(sample)) : t('Voice from a sound no longer here')), voice && t('Voice: {0}', voice)].filter(Boolean).join(' · ')
  const unended = sheet.pictures.filter((one) => Number(one.params.unended ?? 0) > 0).length
  const longest = Math.max(0, ...sheet.pictures.map((one) => one.audio?.seconds ?? 0))
  return (
    <section aria-label={t('Batch of sounds')}>
      <h2 className="line-clamp-2 px-4 pb-2 pt-4 text-sm font-semibold">{sheet.pictures[0]?.params.prompt}</h2>
      {said && <p className="-mt-1 line-clamp-1 px-4 pb-2 text-xs text-muted-foreground" title={said}>{said}</p>}
      {first && !first.params.imported && first.params.model && (
        <div className="px-4 pb-2">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
            className={cn('-ml-1 flex min-h-6 items-center gap-1 rounded px-1 text-xs text-muted-foreground hover:text-foreground', FOCUS)}>
            <ChevronRight className={cn('size-3.5 transition-transform duration-instant', open && 'rotate-90')} aria-hidden />
            {t('How it was made')}
          </button>
          {open && <SoundFacts sound={first} onUse={() => onUse(first)} why={whyNotUse(first)} />}
        </div>
      )}
      {unended > 0 && <p className="-mt-1 px-4 pb-2 text-xs text-warning">{t('The model did not finish a phrase cleanly in {0} {0|sound|sounds}: listen to them, or try another seed.', unended)}</p>}
      {longest > 0 && (
        <div className={cn(GRID, 'h-7 border-y bg-card text-2xs tabular-nums text-muted-foreground')} aria-hidden>
          <span />
          <span>{sheet.pictures.some((one) => one.params.imported) ? '' : t('Seed')}</span>
          <span className="relative h-4">
            {marksOf(longest).map((mark) => {
              const place = (mark / longest) * 100
              return <span key={mark} className="absolute" style={{ left: `${place}%`, transform: place > 96 ? 'translateX(-100%)' : mark ? 'translateX(-50%)' : undefined }}>{clock(mark)}</span>
            })}
          </span>
          <span className="text-right">{t('Duration')}</span>
          <span />
        </div>
      )}
      <ul className={longest > 0 ? '' : 'border-t'}>
        {sheet.pictures.map((one) => <SoundRow key={one.id} sound={one} longest={longest} tall={newest} player={player} onVoice={onVoice} deleting={deleting} />)}
      </ul>
    </section>
  )
}
