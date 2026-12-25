import { Pause, Play, Repeat } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Slider } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const BUTTON =
  'inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-disabled-foreground'
/** How long before the end "Loop point" starts to play, in seconds. */
const BEFORE_LOOP = 1

/** The controls of a short looping film shown on the canvas of a tool (Motion, Puppet warp), in a
 * row under it: play and pause, a place in the film, the loop, and the place where it closes. */
export function PlayerBar({ video }: { video: HTMLVideoElement | null }) {
  const [now, setNow] = useState({ at: 0, length: 0, playing: false, loop: true })
  useEffect(() => {
    if (!video) return
    let frame = 0
    const read = () => {
      const length = Number.isFinite(video.duration) ? video.duration : 0
      setNow({ at: Math.min(video.currentTime, length), length, playing: !video.paused && !video.ended, loop: video.loop })
    }
    const follow = () => {
      read()
      if (!video.paused) frame = requestAnimationFrame(follow)
    }
    const start = () => {
      cancelAnimationFrame(frame)
      follow()
    }
    const events = ['play', 'pause', 'seeked', 'loadedmetadata', 'durationchange', 'ended']
    for (const name of events) video.addEventListener(name, start)
    start()
    return () => {
      cancelAnimationFrame(frame)
      for (const name of events) video.removeEventListener(name, start)
    }
  }, [video])

  const off = !video || !now.length
  const seconds = (value: number) => t('{0} s', value.toFixed(1))
  return (
    <div role="group" aria-label={t('Player')} className="flex h-10 shrink-0 items-center gap-2 border-t bg-background px-2">
      <button type="button" disabled={off} aria-label={now.playing ? t('Pause') : t('Play')} title={now.playing ? t('Pause') : t('Play')} className={cn(BUTTON, 'w-7 px-0')}
        onClick={() => (now.playing ? video?.pause() : void video?.play())}>
        {now.playing ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
      </button>
      <Slider label={t('Place in the video')} disabled={off} value={[now.at]} min={0} max={now.length || 1} step={0.01} className="min-w-16 flex-1"
        onValueChange={([at]) => {
          if (!video) return
          video.pause()
          video.currentTime = at
        }} />
      <span data-player-time className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">{t('{0} of {1}', now.at.toFixed(1), seconds(now.length))}</span>
      <button type="button" disabled={off} aria-pressed={now.loop} title={t('Play it over and over')} className={cn(BUTTON, now.loop ? 'bg-chosen-soft text-chosen-text' : 'text-muted-foreground')}
        onClick={() => {
          if (!video) return
          video.loop = !video.loop
          setNow((was) => ({ ...was, loop: video.loop }))
        }}>
        <Repeat className="size-3.5" aria-hidden />
        {t('Loop')}</button>
      <button type="button" disabled={off} title={t('Play the end into the beginning, to see whether the loop closes')} className={cn(BUTTON, 'text-muted-foreground')}
        onClick={() => {
          if (!video) return
          video.loop = true
          video.currentTime = Math.max(0, now.length - BEFORE_LOOP)
          void video.play()
        }}>
        {t('Loop point')}</button>
    </div>
  )
}
