import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { Kbd } from '@/components/ui/kbd'
import { splitKeys } from '@/lib/tips'

/* Every `title` of the page shown as the page's own tooltip, instead of the system's white box:
 * on hover, and on the keyboard's focus. The element keeps its `title` in the code; while the
 * pointer is on it the attribute is taken off, or the system would show its own beside ours. */

const REST_MS = 450
/** Another one right after the last opens at once, as along a toolbar. */
const NEXT_MS = 300
/** An element taller than this (and without `data-tip-beside`) has its tooltip at the pointer, not under it. */
const TALL = 96
/** The title of a frame is its name, not a tooltip: it stays. */
const TITLED = '[title]:not(iframe)'

type Shown = { text: string; beside: boolean; box: { left: number; right: number; top: number; bottom: number } }

/** What React would have in `title` now: the element may have been drawn anew while it was off. */
const titleNow = (element: Element, otherwise: string) => {
  const key = Object.keys(element).find((name) => name.startsWith('__reactProps$'))
  if (!key) return otherwise
  const title = (element as unknown as Record<string, { title?: unknown }>)[key]?.title
  return typeof title === 'string' ? title : ''
}

export function Tips() {
  const [shown, setShown] = useState<Shown | null>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const tip = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let on: Element | null = null
    let text = ''
    // What stands in for the title while it is off: an icon button may have no other name.
    let named = false
    let timer = 0
    let closedAt = 0
    let open = false
    const pointer = { x: 0, y: 0 }

    /** The title off, kept in `text`; the element still says it to a reader. */
    const take = (element: Element) => {
      text = element.getAttribute('title') ?? ''
      element.setAttribute('aria-description', text)
      named = !element.hasAttribute('aria-label') && !element.hasAttribute('aria-labelledby') && !element.textContent?.trim()
      if (named) element.setAttribute('aria-label', text)
      element.removeAttribute('title')
    }
    // Drawn anew under the pointer with another title: that one is shown, and is off too.
    const watch = new MutationObserver(() => {
      if (!on || !on.getAttribute('title')) return
      if (named) on.removeAttribute('aria-label')
      take(on)
      const now = text
      setShown((was) => (was ? { ...was, text: now } : was))
    })
    const leave = () => {
      window.clearTimeout(timer)
      watch.disconnect()
      if (on) {
        on.removeAttribute('aria-description')
        if (named) on.removeAttribute('aria-label')
        const title = titleNow(on, text)
        if (title) on.setAttribute('title', title)
      }
      on = null
      if (open) closedAt = performance.now()
      open = false
      setShown(null)
    }
    const show = (element: Element, words: string, atPointer: boolean) => {
      if (!element.isConnected || !words.trim()) return
      const rect = element.getBoundingClientRect()
      const beside = element.hasAttribute('data-tip-beside')
      const box = atPointer && !beside && rect.height > TALL
        ? { left: pointer.x, right: pointer.x, top: pointer.y - 4, bottom: pointer.y + 16 }
        : { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
      open = true
      setPlace(null)
      setShown({ text: words, beside, box })
    }
    const over = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      pointer.x = event.clientX
      pointer.y = event.clientY
      const target = event.target as Element | null
      if (on && target && on.contains(target)) {
        const inner = target.closest?.(TITLED)
        if (!inner || !on.contains(inner)) return
      }
      const element = target?.closest?.(TITLED) ?? null
      if (element === on) return
      leave()
      if (!element || !element.getAttribute('title')?.trim()) return
      on = element
      take(element)
      watch.observe(element, { attributes: true, attributeFilter: ['title'] })
      timer = window.setTimeout(() => on && show(on, text, true), performance.now() - closedAt < NEXT_MS ? 60 : REST_MS)
    }
    const move = (event: PointerEvent) => {
      pointer.x = event.clientX
      pointer.y = event.clientY
    }
    const out = (event: PointerEvent) => {
      if (!event.relatedTarget) leave()
    }
    // The keyboard: the title stays where it is, the system shows none on focus.
    const focus = (event: FocusEvent) => {
      const element = event.target as Element
      if (!element.matches?.(':focus-visible') || !element.getAttribute('title')?.trim()) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => document.activeElement === element && show(element, element.getAttribute('title') ?? '', false), REST_MS)
    }
    const away = () => leave()
    window.addEventListener('pointerover', over, true)
    window.addEventListener('pointermove', move, { capture: true, passive: true })
    window.addEventListener('pointerout', out, true)
    window.addEventListener('focusin', focus)
    window.addEventListener('focusout', away)
    // Pressed, typed or scrolled: the tooltip has nothing more to say.
    const hide = () => {
      window.clearTimeout(timer)
      open = false
      setShown(null)
    }
    window.addEventListener('pointerdown', hide, true)
    window.addEventListener('keydown', hide, true)
    window.addEventListener('wheel', hide, { capture: true, passive: true })
    window.addEventListener('blur', away)
    return () => {
      leave()
      window.removeEventListener('pointerover', over, true)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerout', out, true)
      window.removeEventListener('focusin', focus)
      window.removeEventListener('focusout', away)
      window.removeEventListener('pointerdown', hide, true)
      window.removeEventListener('keydown', hide, true)
      window.removeEventListener('wheel', hide, true)
      window.removeEventListener('blur', away)
    }
  }, [])

  // Under the element, over it when there is no room below; never past the window's edge.
  useLayoutEffect(() => {
    const element = tip.current
    if (!element || !shown) return
    const { width, height } = element.getBoundingClientRect()
    const { box } = shown
    if (shown.beside) {
      // Beside a tile, never over its picture: at its right, or at its left where there is no room.
      const right = box.right + 6
      const left = right + width <= window.innerWidth - 6 ? right : Math.max(6, box.left - 6 - width)
      return setPlace({ left, top: Math.max(6, Math.min(window.innerHeight - height - 6, box.top)) })
    }
    const below = box.bottom + 6
    const top = below + height <= window.innerHeight - 6 ? below : Math.max(6, box.top - 6 - height)
    const left = Math.max(6, Math.min(window.innerWidth - width - 6, (box.left + box.right) / 2 - width / 2))
    setPlace({ left, top })
  }, [shown])

  if (!shown) return null
  const { words, keys } = splitKeys(shown.text)
  return createPortal(
    <div
      ref={tip}
      role="tooltip"
      className="pointer-events-none fixed z-[200] max-w-80 whitespace-pre-line break-words rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-elevation-3"
      style={{ left: place?.left ?? 0, top: place?.top ?? 0, visibility: place ? 'visible' : 'hidden' }}
    >
      {words}
      {keys.length > 0 && (
        <span className="ml-2 inline-flex gap-1 align-middle">
          {keys.map((key) => (
            <Kbd key={key}>{key}</Kbd>
          ))}
        </span>
      )}
    </div>,
    document.body,
  )
}
