import { expect, test, type Page } from '@playwright/test'

import { LAYOUTS, type LayoutName } from '../src/lib/layout'
import { current, makeSheet, open, sheets } from './helpers'

// Quick find leads to the place where a thing is done, in the layouts that come with the program.

const box = (page: Page) => page.getByRole('dialog').filter({ has: page.locator('#quick-find') })
const first = (page: Page) => box(page).getByRole('option').first()
async function find(page: Page, words: string) {
  if (!(await box(page).isVisible())) await page.keyboard.press('Control+KeyK')
  await box(page).getByRole('combobox').fill(words)
}

test.beforeEach(async ({ request }) => {
  await makeSheet(request, 'a mill', 1)
  const [sheet] = await sheets(request)
  await request.post('/nyxdiffusion/mark', { data: { id: sheet.pictures[0].id, picked: true } })
})
test.afterEach(async ({ request }) => void (await request.post('/nyxdiffusion/setup', { data: { setup: null } })))

const HIDDEN = 'Hidden in this layout: show and open'
for (const [layout, hidden] of [['standard', []], ['minimal', ['ControlNet', 'Regional Prompter', 'speech']], ['comics', ['speech']]] as [LayoutName, string[]][])
  test(`[UI-149] what is asked for by its name comes first, and is the thing itself: ${layout}`, async ({ page, request }) => {
    expect((await request.post('/nyxdiffusion/setup', { data: { setup: LAYOUTS[layout] } })).ok()).toBe(true)
    await open(page)
    for (const [words, name] of [
      ['ControlNet', 'ControlNet'], ['Regional Prompter', 'Regional Prompter'], ['character sheet', 'Change'], ['watermark', 'Export'], ['cutout', 'Remove the background'],
      ['same character', 'Reference images'], ['IP-Adapter', 'Reference images'], ['IPAdapter', 'Reference images'], ['speech', 'Audio'], ['ADetailer', 'ADetailer: face and hands'],
      ['remove background', 'Remove the background'], ['PNG Info', 'Read a picture file'],
    ]) {
      await find(page, words)
      await expect.soft(first(page), words).toContainText(name)
      await expect.soft(first(page), words).not.toContainText('place in the layout')
      if (hidden.includes(words)) await expect.soft(first(page), words).toContainText(HIDDEN)
      else await expect.soft(first(page), words).not.toContainText(HIDDEN)
    }
    // Both places of ADetailer, told apart; the place of ControlNet in the layout is still found.
    await find(page, 'ADetailer')
    await expect(box(page).getByRole('option').filter({ hasText: 'Anatomy' }).first()).toBeVisible()
    await find(page, 'ControlNet')
    await expect(box(page).getByRole('option').filter({ hasText: 'ControlNet: place in the layout' }).first()).toBeVisible()
  })

test('[UI-150] ControlNet and Regional Prompter are brought into sight in Generate, from another station, over the settings, and out of hiding', async ({ page, request }) => {
  await open(page)
  await page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Video' }).click()
  await find(page, 'ControlNet')
  await page.keyboard.press('Enter')
  await expect(current(page)).toHaveText('Generate')
  await expect(page.locator('[data-block="guides"]')).toBeInViewport()
  await expect(page.locator('[data-block="guides"] button').first()).toBeFocused()
  // Looking changes nothing.
  await expect(page.locator('[data-block="guides"]')).toContainText('0/')

  await find(page, 'ksampler')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: 'Generation settings' })).toBeVisible()
  await find(page, 'Regional Prompter')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-block="regions"]')).toBeInViewport()

  expect((await request.post('/nyxdiffusion/setup', { data: { setup: LAYOUTS.minimal } })).ok()).toBe(true)
  await page.reload()
  await expect(current(page)).toHaveText('Generate')
  await expect(page.getByLabel('Prompt', { exact: true })).toBeVisible()
  await expect(page.locator('[data-block="regions"]')).toHaveCount(0)
  await find(page, 'Regional Prompter')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-block="regions"]')).toBeInViewport()
  await expect(page.locator('[data-block="guides"]')).toHaveCount(0)
  await expect.poll(async () => (await (await request.get('/nyxdiffusion/options')).json()).setup.places.compose.hidden).toEqual(['guides', 'prompt'])
  await find(page, 'speech')
  await page.keyboard.press('Enter')
  await expect(current(page)).toHaveText('Audio')
})
