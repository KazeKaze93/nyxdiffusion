import { useState, type ComponentProps, type KeyboardEvent, type PointerEvent } from 'react'
import { create } from 'zustand'

import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const KEY = 'nyxdiffusion.toolPanel'
export const PANEL = { least: 288, usual: 328, most: 560 }
const STEP = 16

const kept = (value: number) => (Number.isFinite(value) && value > 0 ? Math.round(Math.min(PANEL.most, Math.max(PANEL.least, value))) : PANEL.usual)
const useWidth = create<{ width: number }>(() => ({ width: kept(Number(localStorage.getItem(KEY))) }))
function setWidth(width: number) {
  const next = kept(width)
  useWidth.setState({ width: next })
  if (next === PANEL.usual) localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, String(next))
}

/** The settings at the right of a tool of Fix: one width in every tool, pulled wider or narrower
 * by its left edge (the arrow keys too; a double-click sets the usual width) and kept. */
export function ToolPanel({ className, children, ...props }: ComponentProps<'aside'>) {
  const width = useWidth((state) => state.width)
  const [pulled, setPulled] = useState<{ x: number; width: number } | null>(null)
  const move = (event: PointerEvent) => pulled && setWidth(pulled.width + pulled.x - event.clientX)
  const key = (event: KeyboardEvent) => {
    const to = { ArrowLeft: width + STEP, ArrowRight: width - STEP, Home: PANEL.most, End: PANEL.least }[event.key]
    if (to === undefined) return
    event.preventDefault()
    setWidth(to)
  }
  return (
    <div data-tool-panel className="relative flex min-h-0 max-w-[50%] shrink-0" style={{ width }}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('Width of the settings')}
        aria-valuenow={width}
        aria-valuemin={PANEL.least}
        aria-valuemax={PANEL.most}
        tabIndex={0}
        title={t('Drag to change the width, double-click for the usual one')}
        className={cn('absolute -left-1 bottom-0 top-0 z-30 w-2 cursor-col-resize touch-none outline-none hover:bg-primary/40 focus-visible:bg-primary/60', pulled && 'bg-primary/60')}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          setPulled({ x: event.clientX, width })
        }}
        onPointerMove={move}
        onPointerUp={() => setPulled(null)}
        onPointerCancel={() => setPulled(null)}
        onDoubleClick={() => setWidth(PANEL.usual)}
        onKeyDown={key}
      />
      <aside className={cn('scroll-thin flex w-full min-w-0 flex-col border-l bg-card', className)} {...props}>
        {children}
      </aside>
    </div>
  )
}
