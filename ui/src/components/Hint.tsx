import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { cn } from '@/lib/utils'
import type { Description } from '@/types'
import { t } from '@/lib/i18n'

/* The note on a setting: what the one under the pointer means, or the one reached with Tab.
 * A panel puts its contents in a HintScope with a HintNote in it. */

/** What the note says of a setting: its name, its value now, and what the catalog says. */
export interface Hint {
  name: string
  value?: string
  entry?: Description | null
}

interface Scope {
  hints: Map<string, Hint>
  /** The element of the setting pointed at or focused, by its id. */
  targets: Map<string, Element>
  hover: string
  focus: string
  setHover: (id: string) => void
  setFocus: (id: string) => void
  /** A setting's hint changed while it is the one shown. */
  touch: () => void
}

/** Whether the focus last moved by the keyboard. */
let byKeys = false
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (event) => event.key === 'Tab' && (byKeys = true), true)
  window.addEventListener('pointerdown', () => (byKeys = false), true)
}

const HintContext = createContext<Scope | null>(null)

export function HintScope({ children }: { children: ReactNode }) {
  const hints = useRef(new Map<string, Hint>()).current
  const targets = useRef(new Map<string, Element>()).current
  const [hover, setHover] = useState('')
  const [focus, setFocus] = useState('')
  // A new scope on every touch, so the note reads the changed hint (the map itself stays the same).
  const [tick, setTick] = useState(0)
  const scope = useMemo<Scope>(
    () => ({ hints, targets, hover, focus, setHover, setFocus, touch: () => setTick((count) => count + 1) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hints, targets, hover, focus, tick],
  )
  return <HintContext.Provider value={scope}>{children}</HintContext.Provider>
}

/** Whether the panel has notes: then a setting's hint goes there and not into a `title`. */
export const useInHintScope = () => useContext(HintContext) !== null

/** The props that make an element a setting the note tells of; nothing outside a HintScope. */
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
      scope?.targets.delete(id)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )
  if (!scope || !hint) return {}
  return {
    'data-hint': hint.name,
    onPointerEnter: (event: PointerEvent) => {
      scope.targets.set(id, event.currentTarget)
      scope.setHover(id)
    },
    onPointerLeave: () => scope.setHover(''),
    onFocus: (event: FocusEvent) => {
      // By a press, the pointer is on it already, and then it is worked on.
      if (!byKeys) return
      scope.targets.set(id, event.currentTarget)
      scope.setFocus(id)
    },
    onBlur: () => scope.setFocus(''),
  }
}

/** A box that is one setting for the note. */
export function Hinted({ hint, className, children }: { hint: Hint | null; className?: string; children: ReactNode }) {
  const target = useHintTarget(hint)
  return (
    <div className={className} {...target}>
      {children}
    </div>
  )
}

/** How long the pointer rests on a setting before its note comes; the next one comes at once. */
const REST_MS = 400
/** Between the panel and the note. */
const NOTE_GAP = 8
const NOTE_WIDTH = 288

/** The note on the setting pointed at, or reached with Tab: beside the panel, over the page, so
 * that it covers no setting and takes no room in the panel. */
export function HintNote() {
  const scope = useContext(HintContext)
  const id = scope ? scope.hover || scope.focus : ''
  const hint = scope?.hints.get(id)
  const [shown, setShown] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const open = !!hint && !!hint.entry?.summary && shown === id
  useEffect(() => {
    if (!id) return setShown('')
    // From one setting to the next with a note on show: at once.
    if (shown) return setShown(id)
    const timer = window.setTimeout(() => setShown(id), REST_MS)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
  // A press is work on the setting (a list opened, a field typed in): the note is out of the way.
  useEffect(() => {
    if (!shown) return
    const away = () => setShown('')
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('wheel', away, { capture: true, passive: true })
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('wheel', away, true)
    }
  }, [shown])
  useLayoutEffect(() => {
    const note = box.current
    const target = scope?.targets.get(id)
    if (!open || !note || !target) return
    const setting = target.getBoundingClientRect()
    const panel = (target.closest('aside, [role="dialog"]') ?? target).getBoundingClientRect()
    const left = panel.left - NOTE_GAP - NOTE_WIDTH
    const right = panel.right + NOTE_GAP
    // To the left of the panel, else to its right, else under the setting.
    const beside = left >= NOTE_GAP ? left : right + NOTE_WIDTH <= window.innerWidth - NOTE_GAP ? right : null
    const top = beside === null ? setting.bottom + NOTE_GAP : setting.top
    note.style.left = `${beside ?? Math.max(NOTE_GAP, Math.min(setting.left, window.innerWidth - NOTE_WIDTH - NOTE_GAP))}px`
    note.style.top = `${Math.max(NOTE_GAP, Math.min(top, window.innerHeight - note.offsetHeight - NOTE_GAP))}px`
  })
  if (!open || !hint) return null
  const entry = hint.entry
  return createPortal(
    <div
      ref={box}
      role="note"
      aria-label={t('What the setting does')}
      style={{ width: NOTE_WIDTH }}
      className="nx-show pointer-events-none fixed z-[60] rounded-lg border bg-popover px-3 py-2 text-xs leading-[1.45] text-muted-foreground shadow-elevation-3"
    >
      <p className="font-semibold text-foreground">
        {hint.name}
        {hint.value ? ` · ${hint.value}` : ''}
      </p>
      <p>{[entry?.summary, entry?.use].filter(Boolean).join(' ')}</p>
      {entry?.measured && <p className="mt-1 text-2xs tabular-nums">{entry.measured}</p>}
    </div>,
    document.body,
  )
}

/** The lines under a value's name in an open list: what it is, and what was measured of it.
 * A value the catalog could only say "not described" of has that line in italics; nothing else differs. */
export function ListDetail({ entry }: { entry?: Description | null }) {
  if (!entry) return null
  return (
    <>
      <span className={cn('text-2xs leading-snug text-muted-foreground', entry.source === 'unknown' && 'italic')}>{entry.summary}</span>
      {entry.measured && (
        <span className="text-2xs leading-snug tabular-nums text-muted-foreground">{t('measured:')}{' '}{entry.measured}</span>
      )}
    </>
  )
}
