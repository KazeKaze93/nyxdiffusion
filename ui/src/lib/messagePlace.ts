import { useLayoutEffect, type RefObject } from 'react'

const GAP = 16
/** Narrower than this a message is a column of single words: it goes over the button instead. */
const LEAST = 260

/** Where the messages lie: in the middle of the bottom. An error stays until it is closed, so where
 * they would cover the main button they stand beside its
 * panel, and over the button when there is no room beside it. The zoom of a canvas stays free too:
 * they stand above its bar. */
export function useMessagePlace(at: RefObject<HTMLElement | null>, held: boolean, count: number) {
  useLayoutEffect(() => {
    if (!count || held) return
    const place = () => {
      const own = at.current
      const area = own?.offsetParent
      if (!own || !area) return
      const put = (left: string, maxWidth: string, bottom: string) => void Object.assign(own.style, { left, maxWidth, bottom })
      put('', '', '')
      const room = area.getBoundingClientRect()
      const lies = own.getBoundingClientRect()
      const offZoom = () => {
        const now = own.getBoundingClientRect()
        const tops = [...area.querySelectorAll('[data-zoom]')].map((bar) => bar.getBoundingClientRect())
          .filter((box) => box.width > 0 && box.right > now.left && box.left < now.right && box.bottom > now.top && box.top < now.bottom)
          .map((box) => box.top)
        if (tops.length) own.style.bottom = `${room.bottom - Math.min(...tops) + 8}px`
      }
      const buttons = [...area.querySelectorAll<HTMLElement>('button[data-slot=button].bg-primary')].filter((button) => {
        const box = button.getBoundingClientRect()
        const row = (button.parentElement ?? button).getBoundingClientRect()
        return !own.contains(button) && box.width > 0 && row.right > lies.left && row.left < lies.right && box.bottom > lies.top && box.top < lies.bottom
      })
      if (!buttons.length) return offZoom()
      const panels = buttons.map((button) => (button.closest('aside') ?? button.parentElement ?? button).getBoundingClientRect())
      const left = Math.min(...panels.map((box) => box.left)) - room.left
      const right = room.right - Math.max(...panels.map((box) => box.right))
      const wide = Math.max(left, right) - 2 * GAP
      if (wide >= LEAST) put(`${left >= right ? left / 2 : room.width - right / 2}px`, `${Math.min(wide, 720)}px`, '')
      else put('', '', `${room.bottom - Math.min(...buttons.map((button) => button.getBoundingClientRect().top)) + 8}px`)
      offZoom()
    }
    place()
    // Another station, a panel opened or folded, the window made smaller: looked at while one is shown.
    const again = window.setInterval(place, 300)
    window.addEventListener('resize', place)
    return () => {
      window.clearInterval(again)
      window.removeEventListener('resize', place)
    }
  }, [at, held, count])
}
