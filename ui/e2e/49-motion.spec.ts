import { expect, test, type Page } from '@playwright/test'

import { makeSheet, open, results, sheets } from './helpers'

// Motion v2 (merged decisions of 2026-12-21): what opens fades in short, Less keeps short fades
// and stops what loops, None and a reducing system (when the page follows it) stop everything,
// and the tray shows a group's rest behind `+N` instead of scrolling sideways.
test.describe.configure({ mode: 'serial' })

// The page's side is written as text: the specs are type-checked without the DOM's names.
const choose = (page: Page, motion: string) =>
  page.evaluate(`(() => { localStorage.setItem('nyxdiffusion.motion', '${motion}'); document.documentElement.dataset.motion = '${motion}' })()`)

/** The names of the animations running on the page. */
const running = (page: Page) =>
  page.evaluate(`document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName || 'script')`) as Promise<string[]>

/** Opens the With these menu and says the animation it comes in with ('none' when nothing moves). */
const opening = async (page: Page) => {
  await page.locator('footer').getByRole('button', { name: 'With these' }).click()
  const menu = page.getByRole('menu', { name: 'With these' })
  await expect(menu).toBeVisible()
  const name = await menu.evaluate((element) => (globalThis as unknown as { getComputedStyle: (of: unknown) => { animationName: string } }).getComputedStyle(element).animationName)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  return name
}

const durations = (page: Page) =>
  page.evaluate(`['instant', 'quick', 'base', 'slow'].map((t) => {
    const value = getComputedStyle(document.documentElement).getPropertyValue('--duration-' + t).trim()
    return Math.round(parseFloat(value) * (/[^m]s$/.test(value) ? 1000 : 1)) + 'ms'
  })`) as Promise<string[]>

test('the tray: a group too long for its room shows its rest behind +N, which opens all of it', async ({ page, request }) => {
  test.setTimeout(120_000) // thirty pictures
  await makeSheet(request, 'thirty plums', 30)
  const [sheet] = await sheets(request)
  for (const picture of sheet.pictures) await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page)
  await results(page)
  const drafts = page.locator('footer').getByRole('group', { name: 'draft' })
  const total = Number(await drafts.locator('span.tabular-nums').first().textContent())
  expect(total).toBeGreaterThanOrEqual(30)
  const more = drafts.getByRole('button', { name: /^All \d+ pictures of draft$/ })
  await expect(more).toBeVisible()
  // The shown pictures and the +N add up to the group; nothing is cut by the edge.
  const shown = (await drafts.getByRole('button').count()) - 1
  await expect(more).toHaveText(`+${total - shown}`)
  const footer = (await page.locator('footer').boundingBox())!
  // +N leads the group; the newest picture taken in is in the row, the last thing before the edge.
  const newest = drafts.getByRole('button', { name: /^Seed / }).filter({ has: page.locator(`img[src*="${sheet.pictures[sheet.pictures.length - 1].id}"]`) })
  await expect(newest).toBeVisible()
  const last = (await drafts.getByRole('button', { name: /^Seed / }).last().boundingBox())!
  expect(last.x + last.width).toBeLessThanOrEqual(footer.x + footer.width)
  expect((await more.boundingBox())!.x).toBeLessThan(last.x)
  expect(await page.locator('footer').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await more.click()
  const panel = page.getByRole('dialog', { name: 'draft' })
  await expect(panel.getByRole('button', { name: /^Seed / })).toHaveCount(total)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)

  // Wider, more of the group stands in the row and less is behind +N (all of it when it fits;
  // other specs may have left many pictures in work).
  await page.setViewportSize({ width: 2400, height: 900 })
  const pictures = drafts.getByRole('button', { name: /^Seed / })
  await expect.poll(() => pictures.count()).toBeGreaterThan(shown)
  const wide = await pictures.count()
  if (wide < total) await expect(more).toHaveText(`+${total - wide}`)
  else await expect(more).toHaveCount(0)
})

test('motion: a menu fades in like the system, Less keeps short fades, None and a reducing system stop it', async ({ page, request }) => {
  await makeSheet(request, 'a quince', 1)
  const [sheet] = await sheets(request)
  await request.post('/nyxdiffusion/mark', { data: { id: sheet.pictures[0].id, picked: true } })
  await open(page)
  await results(page)

  await choose(page, 'system')
  expect(await durations(page)).toEqual(['80ms', '140ms', '200ms', '320ms'])
  expect(await opening(page)).toBe('nx-pop')

  await choose(page, 'less')
  expect(await durations(page)).toEqual(['0ms', '80ms', '120ms', '160ms'])
  expect(await opening(page)).toBe('nx-pop')

  await choose(page, 'none')
  expect(await durations(page)).toEqual(['0ms', '0ms', '0ms', '0ms'])
  expect(await opening(page)).toBe('none')

  // The system asks for less motion: like the system, nothing moves; the app's own Less still
  // keeps its short fades (its choice wins over the system's).
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await choose(page, 'system')
  expect(await durations(page)).toEqual(['0ms', '0ms', '0ms', '0ms'])
  expect(await opening(page)).toBe('none')
  await choose(page, 'less')
  expect(await durations(page)).toEqual(['0ms', '80ms', '120ms', '160ms'])
  expect(await opening(page)).toBe('nx-pop')

  // Less stops what loops on its own: a spinner stands.
  await page.evaluate(`(() => {
    for (const name of ['animate-spin', 'animate-pulse', 'nx-moving', 'tf-march']) {
      const probe = document.createElement('div')
      probe.className = name + ' probe'
      document.body.append(probe)
    }
  })()`)
  expect(await running(page)).toEqual([])
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await choose(page, 'system')
  expect((await running(page)).sort()).toEqual(['nx-moving', 'pulse', 'spin', 'tf-march'])
  await choose(page, 'none')
  expect(await running(page)).toEqual([])
  await page.evaluate(`document.querySelectorAll('.probe').forEach((probe) => probe.remove())`)
  await choose(page, 'system')
})

test('motion: the progress line scales its fill, it never tweens its width', async ({ page }) => {
  await open(page)
  const rule = (await page.evaluate(`(() => {
    const probe = document.createElement('div')
    probe.className = 'nx-fill'
    document.body.append(probe)
    const style = getComputedStyle(probe)
    const result = { origin: style.transformOrigin, property: style.transitionProperty }
    probe.remove()
    return result
  })()`)) as { origin: string; property: string }
  expect(rule.property).toBe('transform')
  expect(rule.origin.startsWith('0px')).toBe(true)
})
