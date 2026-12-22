import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'

import { cn } from '@/lib/utils'
import type { Description } from '@/types'
import { t } from '@/lib/i18n'

/* The hint strip (handoff 15c §4, G2): at the foot of a panel, what the setting under the
 * pointer means; with no pointer over one, the focused setting; with neither, a quiet line.
 * A panel puts its contents in a HintScope and the strip at its foot, outside what scrolls. */

/** What the strip says of a setting: its name, its value now, and what the catalog says. */
export interface Hint {
  name: string
  value?: string
  entry?: Description | null
}

interface Scope {
  hints: Map<string, Hint>
  hover: string
  focus: string
  setHover: (id: string) => void
  setFocus: (id: string) => void
  /** A setting's hint changed while it is the one shown. */
  touch: () => void
}

const HintContext = createContext<Scope | null>(null)

export function HintScope({ children }: { children: ReactNode }) {
  const hints = useRef(new Map<string, Hint>()).current
  const [hover, setHover] = useState('')
  const [focus, setFocus] = useState('')
  // A new scope on every touch, so the strip reads the changed hint (the map itself stays the same).
  const [tick, setTick] = useState(0)
  const scope = useMemo<Scope>(
    () => ({ hints, hover, focus, setHover, setFocus, touch: () => setTick((count) => count + 1) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hints, hover, focus, tick],
  )
  return <HintContext.Provider value={scope}>{children}</HintContext.Provider>
}

/** Whether the panel has a strip: then a setting's hint goes there and not into a `title`. */
export const useInHintScope = () => useContext(HintContext) !== null

/** The props that make an element a setting the strip tells of; nothing outside a HintScope. */
export function useHintTarget(hint: Hint | null) {
  const scope = useContext(HintContext)
  const id = useId()
  const key = hint ? `${hint.name}\u0000${hint.value ?? ''}\u0000${hint.entry?.summary ?? ''}\u0000${hint.entry?.measured ?? ''}` : ''
  useEffect(() => {
    if (!scope) return
    if (hint) scope.hints.set(id, hint)
    else scope.hints.delete(id)
    if (scope.hover === id || scope.focus === id) scope.touch()
    // The hint is read again only when what it says changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, scope?.hover, scope?.focus])
  useEffect(
    () => () => {
      scope?.hints.delete(id)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )
  if (!scope || !hint) return {}
  return {
    'data-hint': hint.name,
    onPointerEnter: () => scope.setHover(id),
    onPointerLeave: () => scope.setHover(''),
    onFocus: () => scope.setFocus(id),
    onBlur: () => scope.setFocus(''),
  }
}

/** A box that is one setting for the strip. */
export function Hinted({ hint, className, children }: { hint: Hint | null; className?: string; children: ReactNode }) {
  const target = useHintTarget(hint)
  return (
    <div className={className} {...target}>
      {children}
    </div>
  )
}

/** The strip: three lines of 12 px, the same height whether it says anything or not. `whole`: one
 * line while it has nothing to say, and as high as its words need. */
export function HintStrip({ className, whole }: { className?: string; whole?: boolean }) {
  const scope = useContext(HintContext)
  const pointed = scope ? (scope.hints.get(scope.hover) ?? scope.hints.get(scope.focus)) : undefined
  // Whole, it keeps the last words until the pointer leaves the panel: growing under the pointer
  // it would otherwise take it off the setting, shrink, and give it back without end.
  const box = useRef<HTMLDivElement>(null)
  const [last, setLast] = useState<Hint>()
  if (whole && pointed && pointed !== last) setLast(pointed)
  useEffect(() => {
    const panel = whole ? box.current?.parentElement : null
    if (!panel) return
    const left = () => setLast(undefined)
    panel.addEventListener('pointerleave', left)
    return () => panel.removeEventListener('pointerleave', left)
  }, [whole])
  const hint = pointed ?? (whole ? last : undefined)
  const entry = hint?.entry
  return (
    <div ref={box} role="note" aria-label={t('What the setting does')} className={cn('shrink-0 border-t pt-2', className)}>
      <p className={cn(whole ? 'scroll-thin max-h-[30vh] overflow-y-auto' : 'line-clamp-3 h-[51px]', 'text-xs leading-[1.4] text-muted-foreground')}>
        {hint ? (
          <>
            <span className="font-semibold text-foreground">
              {hint.name}
              {hint.value ? ` · ${hint.value}` : ''}
            </span>
            {entry && (
              <>
                <br />
                {[entry.summary, entry.use].filter(Boolean).join(' ')}
                {entry.measured && (
                  <>
                    <br />
                    <span className="text-[11px] tabular-nums">{entry.measured}</span>
                  </>
                )}
              </>
            )}
          </>
        ) : (
          t('Point at a setting to see what it does.')
        )}
      </p>
    </div>
  )
}

/** The lines under a value's name in an open list: what it is, and what was measured of it.
 * A value the catalog could only say "not described" of has that line in italics; nothing else differs. */
export function ListDetail({ entry }: { entry?: Description | null }) {
  if (!entry) return null
  return (
    <>
      <span className={cn('text-[11px] leading-snug text-muted-foreground', entry.source === 'unknown' && 'italic')}>{entry.summary}</span>
      {entry.measured && (
        <span className="text-[11px] leading-snug tabular-nums text-muted-foreground">{t('measured:')}{' '}{entry.measured}</span>
      )}
    </>
  )
}
