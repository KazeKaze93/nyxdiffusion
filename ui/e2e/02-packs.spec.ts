import { expect, test, type Page } from '@playwright/test'

import { choose, goTo, open, station } from './helpers'

// The list of styles in Generate (remarks 2c, 2d, 11): one pack is chosen and kept, its categories
// stand under it with nothing to unfold; packs are called by names a person reads.
const nav = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const pack = (page: Page) => nav(page).getByRole('combobox', { name: 'Style pack' })
const row = (page: Page, label: string) => nav(page).getByRole('button', { name: new RegExp(`^${label} \\d+$`) })
const headings = (page: Page) => page.locator('main h3')
const place = (page: Page) => page.locator('header').first()

test('a pack chosen lists its categories, and is kept across stations and reloads', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')

  // At first every pack, with the categories of all of them.
  await expect(pack(page)).toHaveText('All packs')
  await row(page, 'All categories').click()
  await expect(headings(page)).toHaveCount(6)
  await expect(place(page)).toContainText('All packs')

  await choose(page, pack(page), /^Creatures/)
  await expect(pack(page)).toHaveText('Creatures')
  await expect(headings(page)).toHaveText([/^Creature/, /^Place/, /^Light/])
  await expect(place(page)).toContainText('Creatures')
  await expect(pack(page)).toHaveAttribute('title', 'styles_creatures.csv')

  // A category, then the whole pack again.
  await row(page, 'Place').click()
  await expect(row(page, 'Place')).toHaveAttribute('aria-pressed', 'true')
  await expect(headings(page)).toHaveText([/^Place/])
  await expect(place(page)).toContainText('Creatures · Place')
  await row(page, 'All categories').click()
  await expect(headings(page)).toHaveText([/^Creature/, /^Place/, /^Light/])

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
  await expect(headings(page)).toHaveCount(6)
  expect(await page.evaluate(() => localStorage.getItem('nyxdiffusion.pack'))).toBe('{"source":"","category":""}')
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
