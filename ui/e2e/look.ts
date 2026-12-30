/** What the eye would catch, asked of the page itself: words hard to read, parts cut or over one
 * another. For the sample of the shared parts and for each station. */
import type { Page } from '@playwright/test'

/** Contrast of each text with what lies behind it, by the browser's own colours. */
export const unreadable = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const rgba = (colour: string) => {
      canvas.clearRect(0, 0, 1, 1)
      canvas.fillStyle = colour
      canvas.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
      return [r, g, b, a / 255]
    }
    const light = (c: number[]) => {
      const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const bad: string[] = []
    let read = 0
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode.textContent!.trim()
      const own = walker.currentNode.parentElement!
      if (!text || own.closest('script, :disabled, [aria-disabled="true"], [data-state-shown="off"]')) continue
      let ground = [255, 255, 255]
      let bright = 1
      const chain: Element[] = []
      for (let at: Element | null = own; at; at = at.parentElement) chain.unshift(at)
      for (const one of chain) {
        const style = getComputedStyle(one)
        const [r, g, b, a] = rgba(style.backgroundColor)
        ground = ground.map((v, i) => v * (1 - a) + [r, g, b][i] * a)
        bright *= Number(/brightness\(([\d.]+)\)/.exec(style.filter)?.[1] ?? 1)
      }
      const [a, b] = [rgba(getComputedStyle(own).color).slice(0, 3), ground].map((c) => light(c.map((v) => Math.min(255, v * bright))))
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      read += 1
      if (ratio < 4.5) bad.push(`${own.closest('[data-side]')?.getAttribute('data-side')} ${own.closest('[data-state-shown]')?.getAttribute('data-state-shown') ?? ''} ${text.slice(0, 24)} ${ratio.toFixed(2)}`)
    }
    return { read, bad }
  })

/** Parts that lie over one another or stick out of their panel, and cut words with no tip. */
export const faults = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = []
    const name = (one: Element) => (one.getAttribute('aria-label') || one.textContent || one.tagName).slice(0, 30)
    for (const panel of document.querySelectorAll('[data-panel]')) {
      const edge = panel.getBoundingClientRect()
      const parts = [...panel.querySelectorAll('button, input')].map((one) => ({ one, box: one.getBoundingClientRect() }))
      for (const { one, box } of parts) if (box.right > edge.right + 0.5 || box.left < edge.left - 0.5) out.push(`out: ${name(one)}`)
      for (const a of parts)
        for (const b of parts)
          if (a.one !== b.one && !a.one.contains(b.one) && !b.one.contains(a.one) && a.box.left + 1.5 < b.box.right && b.box.left + 1.5 < a.box.right && a.box.top + 1.5 < b.box.bottom && b.box.top + 1.5 < a.box.bottom)
            out.push(`over: ${name(a.one)} / ${name(b.one)}`)
    }
    for (const one of document.querySelectorAll('.truncate')) if (one.scrollWidth > one.clientWidth + 1 && !one.closest('[title]')) out.push(`cut: ${name(one)}`)
    for (const one of document.querySelectorAll('button')) {
      const box = one.getBoundingClientRect()
      if (one.scrollWidth > one.clientWidth + 2 && !one.querySelector('.truncate')) out.push(`words out of: ${name(one)}`)
      // The two arrows of a number field share its height; the field itself is typed in and takes the arrow keys.
      if ((box.height < 23.5 || box.width < 23.5) && !one.matches('[role=switch], [role=checkbox], [title="Ввести число"], [data-slot=number] button')) out.push(`small: ${name(one)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}`)
    }
    if (document.documentElement.scrollWidth > innerWidth) out.push('the page scrolls sideways')
    return [...new Set(out)]
  })

/** Controls no scrolling brings into view: cut by a part that hides what runs over it, or outside
 * the window. A part that scrolls is followed on: what is in it can be reached if it can. */
export const outOfReach = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = []
    for (const one of document.querySelectorAll('button, input:not([type=file]), textarea, [role=slider], [role=switch]')) {
      let box: { left: number; right: number; top: number; bottom: number } = one.getBoundingClientRect()
      const own = getComputedStyle(one)
      if (box.right - box.left < 2 || box.bottom - box.top < 2 || own.visibility === 'hidden' || own.opacity === '0' || one.closest('[aria-hidden="true"], [inert]')) continue
      const name = (one.getAttribute('aria-label') || one.textContent || one.getAttribute('placeholder') || one.tagName).trim().slice(0, 30)
      const past = (edge: { left: number; right: number; top: number; bottom: number }) => Math.max(box.right - edge.right, edge.left - box.left, box.bottom - edge.bottom, edge.top - box.top)
      let wrong = 0
      let fixed = own.position === 'fixed'
      for (let at = one.parentElement; at && at !== document.body && !fixed; at = at.parentElement) {
        const style = getComputedStyle(at)
        const edge = at.getBoundingClientRect()
        const across = /auto|scroll/.test(style.overflowX) && at.scrollWidth > at.clientWidth
        const down = /auto|scroll/.test(style.overflowY) && at.scrollHeight > at.clientHeight
        if (across) box = { ...box, left: edge.left, right: edge.right }
        if (down) box = { ...box, top: edge.top, bottom: edge.bottom }
        // A station's part does not cut what runs out of it: it lies over its neighbour then.
        if (/hidden|clip|auto|scroll/.test(style.overflowX + style.overflowY) || at.matches('main, aside, header')) wrong = Math.max(wrong, past(edge))
        fixed = style.position === 'fixed'
      }
      wrong = Math.max(wrong, past({ left: 0, top: 0, right: innerWidth, bottom: innerHeight }))
      if (wrong > 4) out.push(`${name} by ${Math.round(wrong)}`)
      // Seen, but under another part: a press in its middle goes elsewhere.
      const now = one.getBoundingClientRect()
      const [x, y] = [(now.left + now.right) / 2, (now.top + now.bottom) / 2]
      let seen = x > 0 && y > 0 && x < innerWidth && y < innerHeight && own.pointerEvents !== 'none'
      for (let at = one.parentElement; at && seen; at = at.parentElement) {
        const style = getComputedStyle(at)
        const edge = at.getBoundingClientRect()
        if (/hidden|clip|auto|scroll/.test(style.overflowX + style.overflowY) && (x < edge.left + 1 || x > edge.right - 1 || y < edge.top + 1 || y > edge.bottom - 1)) seen = false
      }
      const top = seen ? document.elementFromPoint(x, y) : null
      // Under the foot that stays while its own panel is scrolled: the scrolling brings it out.
      const roll = [...(function* (at: Element | null) { for (; at; at = at.parentElement) yield at })(one.parentElement)].find((at) => /auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)
      if (top && !one.contains(top) && !top.contains(one) && !roll?.contains(top)) out.push(`${name} under ${(top.getAttribute('aria-label') || top.textContent || top.tagName).trim().slice(0, 24)}`)
    }
    if (document.documentElement.scrollWidth > innerWidth) out.push('the page scrolls sideways')
    return [...new Set(out)]
  })

/** Words on show that are too pale for what lies behind them (4.5 to 1, 3 to 1 for large ones), or
 * cut short with no tip that says them whole. Words over pictures are left out: their ground is
 * not a colour. */
export const unclear = (page: Page) =>
  page.evaluate(async () => {
    // A notice still coming in is pale for a moment: what moves and ends is waited for.
    const moving = document.getAnimations().filter((one) => Number.isFinite(Number(one.effect?.getComputedTiming().endTime)))
    await Promise.all(moving.map((one) => one.finished.catch(() => undefined)))
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const rgba = (colour: string) => {
      canvas.clearRect(0, 0, 1, 1)
      canvas.fillStyle = colour
      canvas.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
      return [r, g, b, a / 255]
    }
    const light = (c: number[]) => {
      const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const out: string[] = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode.textContent!.trim()
      const own = walker.currentNode.parentElement!
      if (!text || own.closest('script, style, svg, option, :disabled, [aria-disabled="true"], [aria-hidden="true"], .sr-only')) continue
      const range = document.createRange()
      range.selectNodeContents(walker.currentNode)
      const box = range.getBoundingClientRect()
      const [x, y] = [box.left + Math.min(box.width / 2, 20), box.top + box.height / 2]
      if (box.width < 2 || x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue
      const top = document.elementFromPoint(x, y)
      if (!top || (top !== own && !own.contains(top) && !top.contains(own))) continue // covered, or not taking the pointer
      const style = getComputedStyle(own)
      if (style.visibility === 'hidden') continue
      const under = document.elementsFromPoint(x, y)
      if (under.some((one) => one.matches('img, canvas, video') || getComputedStyle(one).backgroundImage !== 'none')) continue
      let ground = [255, 255, 255]
      let seen = 1
      const chain: Element[] = []
      for (let at: Element | null = own; at; at = at.parentElement) chain.unshift(at)
      for (const one of chain) {
        const now = getComputedStyle(one)
        const [r, g, b, a] = rgba(now.backgroundColor)
        ground = ground.map((v, i) => v * (1 - a) + [r, g, b][i] * a)
        seen *= Number(now.opacity)
      }
      if (seen < 0.05) continue
      const [r, g, b, a] = rgba(style.color)
      const ink = [r, g, b].map((v, i) => v * a * seen + ground[i] * (1 - a * seen))
      const [one, other] = [light(ink), light(ground)]
      const ratio = (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05)
      const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.6 && Number(style.fontWeight) >= 700)
      if (ratio < (large ? 3 : 4.5)) out.push(`pale ${ratio.toFixed(1)}: ${text.slice(0, 30)}`)
      if (/hidden|clip/.test(style.overflowX) && own.scrollWidth > own.clientWidth + 1 && !own.closest('[title]')) out.push(`cut: ${text.slice(0, 40)}`)
    }
    return [...new Set(out)]
  })
