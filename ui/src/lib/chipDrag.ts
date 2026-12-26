/* A chip dragged along a row that wraps: up, down and sideways. Where every chip stands is measured once, at the
 * start; the page is not drawn anew until the chip is let go. Only the ghost and the line move, once a frame. */

const FAR = 4
const EDGE = 28
/** Pixels a frame the list goes by at its very edge. */
const FASTEST = 14

interface Spot {
  key: string
  left: number
  right: number
  top: number
  bottom: number
}
/** The chip before which one let go at (x, y) stands, null for after all; and where the line is drawn. */
export function spotAt(spots: Spot[], x: number, y: number): { before: string | null; x: number; top: number; bottom: number } | null {
  if (!spots.length) return null
  // The row nearest by height, then the first chip whose middle is to the right.
  let row = spots[0]
  let near = Infinity
  for (const one of spots) {
    const away = y < one.top ? one.top - y : y > one.bottom ? y - one.bottom : 0
    if (away < near) [row, near] = [one, away]
  }
  const mine = spots.filter((one) => Math.abs(one.top - row.top) < 4)
  const next = mine.find((one) => x < (one.left + one.right) / 2)
  if (next) return { before: next.key, x: next.left - 3, top: next.top, bottom: next.bottom }
  const last = mine[mine.length - 1]
  const after = spots[spots.indexOf(last) + 1]
  return { before: after?.key ?? null, x: last.right + 3, top: last.top, bottom: last.bottom }
}

/** Begin with the press on a chip; a press that does not move stays a click. `list` holds `[data-chip]`s, is
 * positioned and may scroll; `line` is an element in it. */
export function dragChip(event: PointerEvent, list: HTMLElement, line: HTMLElement, onDrop: (key: string, before: string | null) => void) {
  const chip = (event.target as Element).closest<HTMLElement>('[data-chip]')
  if (event.button !== 0 || event.pointerType === 'touch' || !chip) return
  const key = chip.dataset.chip!
  const from = { x: event.clientX, y: event.clientY }
  const now = { ...from }
  let spots: Spot[] = []
  let box = list.getBoundingClientRect()
  let ghost: HTMLElement | null = null
  let frame = 0
  let found: ReturnType<typeof spotAt> = null

  const begin = () => {
    box = list.getBoundingClientRect()
    const place = (one: Element) => {
      const at = one.getBoundingClientRect()
      return { left: at.left - box.left, right: at.right - box.left, top: at.top - box.top + list.scrollTop, bottom: at.bottom - box.top + list.scrollTop }
    }
    spots = [...list.querySelectorAll<HTMLElement>('[data-chip]')].map((one) => ({ key: one.dataset.chip!, ...place(one) }))
    const at = chip.getBoundingClientRect()
    ghost = chip.cloneNode(true) as HTMLElement
    ghost.removeAttribute('data-chip')
    ghost.setAttribute('aria-hidden', 'true')
    ghost.dataset.chipGhost = ''
    Object.assign(ghost.style, { position: 'fixed', left: '0', top: '0', width: `${at.width}px`, margin: '0', zIndex: '100', background: 'hsl(var(--card))', pointerEvents: 'none', willChange: 'transform' })
    document.body.append(ghost)
    chip.style.opacity = '0.35'
    document.documentElement.classList.add('dragging-chip')
    chip.setPointerCapture?.(event.pointerId)
  }
  const draw = () => {
    frame = 0
    if (!ghost) return
    // Beside the pointer, so that the line under it is seen.
    ghost.style.transform = `translate3d(${now.x + 12}px, ${now.y - 22}px, 0)`
    const above = box.top + EDGE - now.y
    const under = now.y - (box.bottom - EDGE)
    const scrolls = list.scrollHeight > list.clientHeight + 1
    const by = !scrolls ? 0 : above > 0 && list.scrollTop > 0 ? -above : under > 0 && list.scrollTop < list.scrollHeight - list.clientHeight - 1 ? under : 0
    if (by) list.scrollTop += Math.sign(by) * Math.min(FASTEST, 2 + Math.abs(by) / 3)
    // Let go far from the row, nothing changes.
    const outside = now.x < box.left - 60 || now.x > box.right + 60 || now.y < box.top - 60 || now.y > box.bottom + 60
    const spot = outside ? null : spotAt(spots, now.x - box.left, now.y - box.top + list.scrollTop)
    const mine = spots.findIndex((one) => one.key === key)
    found = spot && spot.before !== key && spot.before !== (spots[mine + 1]?.key ?? null) ? spot : null
    line.style.visibility = found ? 'visible' : 'hidden'
    if (found) {
      line.style.height = `${found.bottom - found.top}px`
      line.style.transform = `translate3d(${Math.max(0, found.x - 1)}px, ${found.top}px, 0)`
    }
    if (by) ask()
  }
  const ask = () => {
    if (!frame) frame = requestAnimationFrame(draw)
  }
  const move = (moved: PointerEvent) => {
    now.x = moved.clientX
    now.y = moved.clientY
    if (!ghost) {
      if (Math.hypot(now.x - from.x, now.y - from.y) < FAR) return
      begin()
    }
    moved.preventDefault()
    ask()
  }
  const end = (drop: boolean) => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('blur', cancel)
    window.removeEventListener('keydown', onKey, true)
    if (frame) cancelAnimationFrame(frame)
    if (!ghost) return
    if (drop) draw()
    if (frame) cancelAnimationFrame(frame)
    ghost.remove()
    ghost = null
    line.style.visibility = 'hidden'
    chip.style.opacity = ''
    document.documentElement.classList.remove('dragging-chip')
    // The click that comes with letting go is not a click on the chip.
    const swallow = (click: Event) => {
      click.stopPropagation()
      click.preventDefault()
    }
    window.addEventListener('click', swallow, { capture: true, once: true })
    window.setTimeout(() => window.removeEventListener('click', swallow, true))
    if (drop && found) onDrop(key, found.before)
  }
  const up = (let_go: PointerEvent) => {
    now.x = let_go.clientX
    now.y = let_go.clientY
    end(true)
  }
  const cancel = () => end(false)
  const onKey = (pressed: KeyboardEvent) => {
    if (pressed.key !== 'Escape' || !ghost) return
    pressed.preventDefault()
    pressed.stopPropagation()
    end(false)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('blur', cancel)
  window.addEventListener('keydown', onKey, true)
}
