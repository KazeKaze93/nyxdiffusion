import { expect, test, type Page } from '@playwright/test'

import { choose, current, goTo, makeSheet, open, sheets } from './helpers'

/* The station a start of the program opens on. A new page here is a new window, as a start is; loading the
 * page anew in it is a reload, or the engine started again. The browser keeps the rest, as it does on a disk. */

const setStart = (page: Page, start?: string, hidden: string[] = []) =>
  page.request.post('/nyxdiffusion/setup', {
    data: { setup: { kind: 'nyxdiffusion-setup', version: 1, name: '', note: '', known: hidden, places: hidden.length ? { stations: { order: hidden, hidden } } : {}, ...(start ? { start } : {}) } },
  })
const usual = (page: Page) => page.request.post('/nyxdiffusion/setup', { data: { setup: null } })

/** The program closed and started again. */
async function restarted(page: Page) {
  const next = await page.context().newPage()
  await page.close()
  await open(next)
  return next
}

test.beforeEach(({ page }) => usual(page))
test.afterEach(async ({ request }) => void (await request.post('/nyxdiffusion/setup', { data: { setup: null } })))

test('[UI-121] a start opens on Generate, whatever was open last', async ({ page }) => {
  await open(page)
  await goTo(page, 'Settings')
  await expect(current(page)).toHaveText('Settings')
  const second = await restarted(page)
  await expect(current(second)).toHaveText('Generate')
  await goTo(second, 'Library')
  await expect(current(await restarted(second))).toHaveText('Generate')
})

test('[UI-122] loaded anew in one run the page stays where it was, Settings and a chosen start too', async ({ page }) => {
  await setStart(page, 'stats')
  await open(page)
  await expect(current(page)).toHaveText('Statistics')
  for (const name of ['Library', 'Settings']) {
    await goTo(page, name)
    await page.reload()
    await expect(current(page)).toHaveText(name)
  }
  // The engine started again: the window goes to the program's own page and comes back.
  await page.goto('about:blank')
  await open(page)
  await expect(current(page)).toHaveText('Settings')
})

test('[UI-123] the last one open comes back, never Settings: then the one before it', async ({ page }) => {
  await setStart(page, 'last')
  await open(page)
  await goTo(page, 'Library')
  let next = await restarted(page)
  await expect(current(next)).toHaveText('Library')
  await goTo(next, 'Settings')
  await next.reload() // Settings again, and what was before it is not forgotten
  await expect(current(next)).toHaveText('Settings')
  next = await restarted(next)
  await expect(current(next)).toHaveText('Library')
})

test('[UI-124] Fix comes back with its picture under the last one open alone', async ({ page, request }) => {
  await makeSheet(request, 'a start in fix', 1)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await setStart(page, 'last')
  await open(page)
  await page.evaluate((fixing) => localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'settings', fixing: null, worked: { station: 'fix', fixing } })), id)
  let next = await restarted(page)
  await expect(current(next)).toHaveText('Fix')
  await setStart(next)
  next = await restarted(next)
  await expect(current(next)).toHaveText('Generate')
})

test('[UI-125] a chosen station that is hidden or not there gives Generate', async ({ page }) => {
  await setStart(page, 'stats', ['stats'])
  await open(page)
  await expect(current(page)).toHaveText('Generate')
  await setStart(page, 'nosuch')
  const next = await restarted(page)
  await expect(current(next)).toHaveText('Generate')
  // The last one open, hidden since.
  await setStart(next, 'last')
  await goTo(next, 'Library')
  await setStart(next, 'last', ['library'])
  await expect(current(await restarted(next))).toHaveText('Generate')
})

test('[UI-126] the choice is found by its words, in Settings and by Ctrl+K, and holds', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 })
  await open(page)
  await goTo(page, 'Settings')
  const search = page.getByRole('searchbox', { name: 'Search settings' }).or(page.getByRole('textbox', { name: 'Search settings' }))
  for (const words of ['start', 'startup', 'opens on']) {
    await search.fill(words)
    await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: /^Opens on/ })).toBeVisible()
  }
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: /^Opens on/ }).click()
  const field = page.locator('[data-setting="opens"]').getByRole('combobox', { name: 'Opens on' })
  await expect(field).toBeInViewport()
  await expect(field).toHaveText('Generate')
  const kept = page.waitForResponse((answer) => answer.url().endsWith('/setup') && answer.request().method() === 'POST')
  await choose(page, field, 'Library')
  expect((await (await kept).json()).setup.start).toBe('library')
  await expect(field).toHaveText('Library')

  await goTo(page, 'Generate')
  await page.keyboard.press('Control+k')
  await page.keyboard.type('startup')
  await page.getByRole('dialog').getByRole('option', { name: /Opens on/ }).or(page.getByRole('dialog').getByRole('button', { name: /Opens on/ })).first().click()
  await expect(field).toBeInViewport()
  await expect(current(await restarted(page))).toHaveText('Library')
})
