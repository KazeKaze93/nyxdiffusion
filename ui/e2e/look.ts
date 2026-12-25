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
      if ((box.height < 23.5 || box.width < 23.5) && !one.matches('[role=switch], [role=checkbox], [title="Ввести число"]')) out.push(`small: ${name(one)} ${box.width.toFixed(0)}x${box.height.toFixed(0)}`)
    }
    if (document.documentElement.scrollWidth > innerWidth) out.push('the page scrolls sideways')
    return [...new Set(out)]
  })
