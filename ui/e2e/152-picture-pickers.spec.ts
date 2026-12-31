import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import { goTo, makeSheet, open, settled, sheets } from './helpers'

/* Where a picture is chosen, in the smallest window and with pictures in the tray, whose foot is the taller for them. */

const CARD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=',
  'base64',
)
const SMALLEST = { width: 960, height: 520 }

/** Pictures in the tray by the row, and reference images. */
async function full(request: APIRequestContext) {
  await settled(request)
  await makeSheet(request, 'a lighthouse', 12)
  for (const { id } of (await sheets(request))[0].pictures) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  for (const name of ['one', 'two', 'three', 'four', 'five', 'six']) expect((await request.post(`/nyxdiffusion/references/add?name=${name}.png`, { data: CARD })).ok()).toBe(true)
}

/** Whether the middle of a tile is in sight as it stands, with nothing scrolled and nothing over it. */
const middle = (tile: Locator) =>
  tile.evaluate((node) => {
    const box = node.getBoundingClientRect()
    return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
  })
const tiles = (page: Page) => page.locator('[data-picture-sources] button:has(img)')

for (const code of ['en', 'ru', 'zh-CN'])
  test(`[CN-022] the picture for a ControlNet is seen and pressed in its middle in the smallest window, ${code}`, async ({ page, request }) => {
    const said = code === 'en' ? {} : (JSON.parse(fs.readFileSync(`../nyxdiffusion/locales/${code}.json`, 'utf8')) as { strings: Record<string, string> }).strings
    const t = (text: string) => (said as Record<string, string>)[text] ?? text
    await full(request)
    await page.setViewportSize(SMALLEST)
    await page.addInitScript((code) => localStorage.setItem('nyxdiffusion.language', code), code)
    await page.goto('/nyxdiffusion/ui')
    await page.getByRole('navigation', { name: t('Stations') }).getByRole('button', { name: t('Generate'), exact: true }).click()
    await page.locator('aside').getByRole('button', { name: t('Add a ControlNet') }).click()
    for (const from of ['Tray', 'Recent', 'Library', 'Reference images']) {
      await page.locator('[data-picture-sources]').getByRole('radio', { name: t(from), exact: true }).click()
      await expect(tiles(page).first()).toBeVisible()
      await expect.poll(() => middle(tiles(page).first()), { message: from }).toBe(true)
    }
    // The last of them is come to by scrolling.
    await tiles(page).last().scrollIntoViewIfNeeded()
    expect(await middle(tiles(page).last())).toBe(true)
    await tiles(page).first().click()
    await expect(page.locator('.nx-guide-room')).toBeVisible()
  })

for (const [name, place, press] of [
  ['the first frame of a video', 'Video', (page: Page) => page.getByRole('group', { name: 'First frame', exact: true }).getByRole('button').first()],
  ['a reference image', 'Generate', (page: Page) => page.getByRole('button', { name: 'From my pictures' })],
] as const)
  test(`[UI-136] the panel with the pictures lies in the smallest window, its pictures in sight: ${name}`, async ({ page, request }) => {
    await full(request)
    await page.setViewportSize(SMALLEST)
    await open(page)
    await goTo(page, place)
    if (place === 'Generate') await page.getByRole('button', { name: /^Reference images/ }).click()
    await press(page).click()
    const panel = page.getByRole('dialog').filter({ has: page.locator('[data-picture-sources]') })
    await expect(tiles(page).first()).toBeVisible()
    await expect.poll(() => middle(tiles(page).first())).toBe(true)
    const box = (await panel.boundingBox())!
    expect(box.y >= 0 && box.y + box.height <= SMALLEST.height, JSON.stringify(box)).toBe(true)
    await tiles(page).last().scrollIntoViewIfNeeded()
    expect(await middle(tiles(page).last())).toBe(true)
  })
