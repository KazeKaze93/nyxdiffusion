import { useEffect, useRef, useState } from 'react'

import { clip, outside } from '@/lib/civitai'

/* A Civitai video plays under the mouse (as in ruledesk's video preview): the tile shows its still
 * frame; held over it for HOVER_DELAY, a small muted copy plays on top in a loop and is unloaded
 * when the mouse leaves. Loaded only then. One that failed is left alone for RETRY_AFTER. */

export const HOVER_DELAY = 200
const RETRY_AFTER = 30_000
/** A clip's address → when it last failed to load. */
const failedAt = new Map<string, number>()

/** The handlers for the box the picture sits in, and the video to put in it (null when none). */
export function useHoverClip(url: string, width: number) {
  const source = clip(url, width)
  const [on, setOn] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const enter = () => {
    if (!source || Date.now() - (failedAt.get(source) ?? -Infinity) < RETRY_AFTER) return
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOn(true), HOVER_DELAY)
  }
  const leave = () => {
    window.clearTimeout(timer.current)
    setOn(false)
  }
  const video =
    on && source ? (
      <video
        src={outside(source)}
        muted
        loop
        autoPlay
        playsInline
        aria-hidden
        data-clip
        onError={() => {
          failedAt.set(source, Date.now())
          setOn(false)
        }}
        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
      />
    ) : null
  return { handlers: { onPointerEnter: enter, onPointerLeave: leave }, video }
}
