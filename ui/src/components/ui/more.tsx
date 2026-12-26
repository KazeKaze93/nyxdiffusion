import { useEffect, useRef, useState } from 'react'

import { t } from '@/lib/i18n'
import { Button } from './button'

/** Parts in a row that may add nothing to the screen before the next waits for a press. */
const MOST_EMPTY = 2

/** The nearest element that scrolls what `from` is in; null is the window. */
function scroller(from: HTMLElement): HTMLElement | null {
  for (let at = from.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at
  }
  return null
}

/**
 * The end of a list that comes in parts: the next is asked for two screens before it is reached.
 * After a part that failed, or two that showed nothing new (all of it installed already, say), it
 * waits for a press. `shown` is how many are on the screen; `left` how many are still to come, when known.
 */
export function MoreOnScroll({ onMore, loading, failed, shown, left }: { onMore: () => void; loading: boolean; failed?: boolean; shown: number; left?: number }) {
  const line = useRef<HTMLDivElement>(null)
  const ask = useRef(onMore)
  ask.current = onMore
  // How many were shown when a part was last asked for, and the parts since that added nothing.
  const before = useRef(-1)
  const empty = useRef(0)
  const [paused, setPaused] = useState(false)
  const next = () => {
    empty.current = before.current === shown ? empty.current + 1 : 0
    before.current = shown
    if (empty.current >= MOST_EMPTY) return setPaused(true)
    ask.current()
  }
  const go = useRef(next)
  go.current = next
  const waits = !!failed || paused
  useEffect(() => {
    if (!line.current || loading || waits) return
    // Made anew after each part: a line still in reach is told of at once, so a short part is followed by the next.
    const watch = new IntersectionObserver((seen) => {
      if (!seen.some((one) => one.isIntersecting)) return
      watch.disconnect()
      go.current()
    }, { root: scroller(line.current), rootMargin: '200% 0px' })
    watch.observe(line.current)
    return () => watch.disconnect()
  }, [loading, waits, shown])
  return (
    <div ref={line} data-more className="col-span-full flex min-h-8 items-center justify-center py-2 text-xs text-muted-foreground">
      {waits && !loading ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            before.current = -1
            empty.current = 0
            setPaused(false)
            ask.current()
          }}
        >
          {failed ? t('Try again') : left === undefined ? t('Show more') : t('Show more ({0} left)', left)}
        </Button>
      ) : (
        // Said only while a part is on its way: a list resting far above its end is not loading.
        loading && <span role="status">{t('Loading more…')}</span>
      )}
    </div>
  )
}
