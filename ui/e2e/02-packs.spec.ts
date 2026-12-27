import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, open, station, tab } from './helpers'

// The list of styles in Generate: one pack is chosen and kept, its categories
// stand under it with nothing to unfold; packs are called by names a person reads.
const nav = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const pack = (page: Page) => nav(page).getByRole('combobox', { name: 'Style pack' })
const row = (page: Page, label: string) => nav(page).getByRole('button', { name: new RegExp(`^${label} \\d+$`) })
const headings = (page: Page) => page.locator('main h3')
const place = (page: Page) => page.locator('header').first()

test('a pack chosen lists its categories, and is kept across stations and reloads', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')

  // At first every pack, each category once: Place is in both.
  await expect(pack(page)).toHaveText('All packs')
  await row(page, 'All categories').click()
  await expect(headings(page)).toHaveCount(5)
  await expect(place(page)).toContainText('All packs')

  await choose(page, pack(page), /^Creatures/)
  await expect(pack(page)).toHaveText('Creatures')
  await expect(headings(page)).toHaveText([/^Creature/, /^Light/, /^Place/])
  await expect(place(page)).toContainText('Creatures')
  await expect(pack(page)).toHaveAttribute('title', 'styles_creatures.csv')

  // A category, then the whole pack again.
  await row(page, 'Place').click()
  await expect(row(page, 'Place')).toHaveAttribute('aria-pressed', 'true')
  await expect(headings(page)).toHaveText([/^Place/])
  await expect(place(page)).toContainText('Creatures · Place')
  await row(page, 'All categories').click()
  await expect(headings(page)).toHaveText([/^Creature/, /^Light/, /^Place/])

  // The models and the favourites do not change the pack worked in.
  await row(page, 'Place').click()
  await row(page, 'LoRAs').click()
  await expect(place(page)).toContainText('LoRAs')
  await expect(pack(page)).toHaveText('Creatures')
  await expect(row(page, 'Place')).toHaveAttribute('aria-pressed', 'false')

  await goTo(page, 'Library')
  await goTo(page, 'Generate')
  await expect(pack(page)).toHaveText('Creatures')
  await page.reload()
  await station(page, 'Generate').waitFor()
  await expect(pack(page)).toHaveText('Creatures')
  await expect(row(page, 'Place')).toHaveAttribute('aria-pressed', 'true')
  await expect(headings(page)).toHaveText([/^Place/])
})

/** The program started again: a new window with what the last one kept. */
const again = async (page: Page) => {
  const next = await page.context().newPage()
  await page.close()
  await open(next)
  await station(next, 'Generate').click()
  await tab(next, 'Styles').click()
  return next
}
const cells = (page: Page) => page.locator('main [data-cell]')
const pressed = (page: Page) => nav(page).locator('[aria-pressed="true"]')

test('[STYLE-029] a start opens no category: the pack stays, no style is listed, neither row is marked', async ({ page: first }) => {
  await open(first)
  await goTo(first, 'Generate')
  await choose(first, pack(first), /^Creatures/)
  await row(first, 'Place').click()
  await expect(headings(first)).toHaveText([/^Place/])

  let page = await again(first)
  await expect(pack(page)).toHaveText('Creatures')
  await expect(headings(page)).toHaveCount(0)
  await expect(cells(page)).toHaveCount(0)
  await expect(page.getByText('Choose a category or type a search.')).toBeVisible()
  await expect(pressed(page)).toHaveCount(0)
  await expect(place(page)).toContainText('Creatures')
  await expect(place(page)).not.toContainText('Place')

  // The search looks through the pack, and the place is empty again without it.
  const search = page.getByRole('searchbox', { name: 'Find a style' })
  await search.fill('dragon')
  await expect(headings(page)).toHaveText([/^Creature/])
  await expect(cells(page).first()).toBeVisible()
  await search.fill('lantern')
  await expect(page.getByText('No style matches.', { exact: false })).toBeVisible()
  await search.fill('')
  await expect(cells(page)).toHaveCount(0)
  await expect(page.getByText('Choose a category or type a search.')).toBeVisible()

  // Models and back by "+ Styles": still nothing chosen. A random style is of the open pack.
  await page.locator('aside').getByRole('button', { name: 'Choose LoRAs' }).click()
  await expect(place(page)).toContainText('LoRAs')
  await page.locator('aside').getByRole('button', { name: 'Choose styles' }).click()
  await expect(cells(page)).toHaveCount(0)
  await expect(pressed(page)).toHaveCount(0)
  await nav(page).getByRole('button', { name: 'More for Creature', exact: true }).click()
  await page.getByRole('menu').getByRole('menuitemcheckbox', { name: /^Random style per image/ }).click()
  await expect(page.locator('aside').getByLabel('Prompt', { exact: true })).toHaveValue(/\{sg:creature@styles_creatures\}/i)

  // The favourites and all categories are listed as before.
  await nav(page).getByRole('button', { name: /^Favourites/ }).first().click()
  await expect(page.getByText('Choose a category or type a search.')).toHaveCount(0)
  await row(page, 'All categories').click()
  await expect(row(page, 'All categories')).toHaveAttribute('aria-pressed', 'true')
  await expect(headings(page)).toHaveText([/^Creature/, /^Light/, /^Place/])

  // All packs: the same at the next start.
  await choose(page, pack(page), 'All packs')
  await expect(headings(page)).toHaveCount(5)
  page = await again(page)
  await expect(pack(page)).toHaveText('All packs')
  await expect(cells(page)).toHaveCount(0)
  await expect(pressed(page)).toHaveCount(0)
})

test('[STYLE-030] another station and back: the category and the place in the list are as they were', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 520 })
  await open(page)
  await goTo(page, 'Generate')
  await row(page, 'Creature').click()
  await expect(headings(page)).toHaveText([/^Creature/])
  await page.getByRole('group', { name: 'Size of the tiles' }).getByRole('button', { name: 'L', exact: true }).click()
  const grid = page.locator('main [aria-busy]')
  await expect.poll(() => grid.evaluate((one) => one.scrollHeight - one.clientHeight)).toBeGreaterThan(40)
  await grid.evaluate((one) => (one.scrollTop = 35))
  await page.waitForTimeout(100)
  await station(page, 'Settings').click()
  await expect(grid).toHaveCount(0)
  await station(page, 'Generate').click()
  await expect(row(page, 'Creature')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => grid.evaluate((one) => one.scrollTop)).toBe(35)
})

test('the search works inside the pack; all packs join a category they share', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  const search = page.getByRole('searchbox', { name: 'Find a style' })
  await row(page, 'All categories').click()
  const whole = Number((await row(page, 'All categories').textContent())!.match(/\d+$/)![0])
  await choose(page, pack(page), /^Creatures/)
  const inside = Number((await row(page, 'All categories').textContent())!.match(/\d+$/)![0])
  expect(inside).toBeLessThan(whole)
  await expect(page.locator('main')).toContainText(new RegExp(`${inside} styles`))
  await search.fill('dragon')
  await expect(headings(page)).toHaveText([/^Creature/])
  // No style of another pack is found from here.
  await search.fill('lantern')
  const here = await page.locator('main').textContent()
  await choose(page, pack(page), 'All packs')
  await expect(page.locator('main')).not.toHaveText(here!)
  // Every category once, whatever number of packs has it.
  await search.fill('')
  const names = (await nav(page).getByRole('button').allTextContents()).map((text) => text.replace(/\d+$/, ''))
  expect(new Set(names.filter(Boolean)).size).toBe(names.filter(Boolean).length)
})

test('a pack that is gone: all packs again, with nothing broken', async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seen')) localStorage.setItem('nyxdiffusion.pack', JSON.stringify({ source: 'styles_gone.csv', category: 'Nowhere' }))
    sessionStorage.setItem('seen', '1')
  })
  await open(page)
  await goTo(page, 'Generate')
  await expect(pack(page)).toHaveText('All packs')
  await expect(row(page, 'All categories')).toBeVisible()
  await row(page, 'All categories').click()
  await expect(headings(page)).toHaveCount(5)
  expect(await page.evaluate(() => localStorage.getItem('nyxdiffusion.pack'))).toBe('{"source":""}')
})

test('the list is pulled wider by its edge, by mouse and keys, and keeps its width', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 })
  await open(page)
  await goTo(page, 'Generate')
  const wide = async () => Math.round((await nav(page).boundingBox())!.width)
  expect(await wide()).toBe(224)
  const edge = page.getByRole('separator', { name: 'Width of the list' })
  const at = (await edge.boundingBox())!
  await page.mouse.move(at.x + 4, at.y + 200)
  await page.mouse.down()
  await page.mouse.move(at.x + 84, at.y + 200, { steps: 4 })
  await page.mouse.up()
  expect(await wide()).toBe(304)
  await edge.press('ArrowRight')
  expect(await wide()).toBe(320)
  await page.reload()
  await station(page, 'Generate').waitFor()
  await expect.poll(wide).toBe(320)
  await edge.press('Home')
  expect(await wide()).toBe(176)
  // Pulled past the most it can be, it stops there.
  const again = (await edge.boundingBox())!
  await page.mouse.move(again.x + 4, again.y + 200)
  await page.mouse.down()
  await page.mouse.move(again.x + 704, again.y + 200, { steps: 4 })
  await page.mouse.up()
  expect(await wide()).toBe(420)
  await edge.dblclick()
  expect(await wide()).toBe(224)
})
