import { expect, test, type Page } from '@playwright/test'

import { goTo, makeSheet, open, results, settled, sheets, station } from './helpers'

const list = (page: Page) => page.locator('main .scroll-thin').first()
/** The newest sheet's heading is in the window of the list. */
const newestInView = (page: Page) =>
  expect
    .poll(async () => {
      const box = (await list(page).boundingBox())!
      const top = (await list(page).locator('section > header').first().boundingBox())!
      return top.y >= box.y - 1 && top.y < box.y + box.height
    })
    .toBe(true)

// A sheet that came from elsewhere, put above the ones on show, must not move the tile under the
// pointer.
test('a sheet made elsewhere keeps the tile under the pointer where it was, and says it is above', async ({ page, request }) => {
  await makeSheet(request, 'a quiet harbour at dawn', 4)
  const [first] = await sheets(request)
  await request.post('/nyxdiffusion/mark', { data: { id: first.pictures[3].id, picked: true } })
  await open(page)
  await results(page)
  await list(page).evaluate((element) => (element.scrollTop = 0))
  const tile = page.getByRole('button', { name: /: press to pick$/ }).nth(1)
  const label = (await tile.getAttribute('aria-label'))!
  const box = (await tile.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)

  // The page reads the library again when a job of its own ends: a picture finished, by the
  // keyboard, so that the pointer stays where it is.
  await makeSheet(request, 'made elsewhere', 2)
  await page.getByRole('button', { name: /^Hires fix \d+$/ }).focus()
  await page.keyboard.press('Enter')
  const note = page.getByRole('button', { name: 'New pictures above ↑' })
  await expect(note).toBeVisible({ timeout: 20_000 })
  // In its own batch: with a seed kept in the form both have it.
  const after = (await list(page).locator('section').filter({ hasText: 'a quiet harbour at dawn' }).first().getByRole('button', { name: label }).boundingBox())!
  expect(Math.abs(after.y - box.y)).toBeLessThan(2)
  await note.click()
  await expect(note).toBeHidden()
  await expect.poll(() => list(page).evaluate((element) => element.scrollTop)).toBeLessThan(10)
})

// Remark 15: what was asked for here is what the person waits for.
test('More like this from far below goes to the new sheet at once', async ({ page, request }) => {
  // Two batches are made and completed while it looks: long on a busy machine.
  test.slow()
  for (const words of ['one harbour', 'two harbours', 'three harbours']) await makeSheet(request, words, 6)
  await open(page)
  await results(page)
  await page.locator('aside [aria-label="Batch count"]').fill('4')
  await list(page).evaluate((element) => (element.scrollTop = element.scrollHeight))
  const tile = page.locator('.tile-box').last()
  await tile.hover()
  await tile.getByRole('button', { name: /: more like this$/ }).click()
  await newestInView(page)
  // The one gone to is the one shown large.
  await expect(list(page).locator('section').first().locator('[data-fit]')).toHaveCount(1)
  await settled(request)
  await expect(list(page).locator('section > header').first()).toContainText(/Like/i)
  await newestInView(page)

  // Scrolled away while it is made: said to be above once ready, not pulled back.
  await page.locator('.tile-box').first().hover()
  await page.locator('.tile-box').first().getByRole('button', { name: /: more like this$/ }).click()
  await newestInView(page)
  await page.waitForTimeout(600)
  await list(page).evaluate((element) => (element.scrollTop = element.scrollHeight))
  const left = await list(page).evaluate((element) => element.scrollTop)
  expect(left).toBeGreaterThan(100)
  const note = page.getByRole('button', { name: 'New pictures above ↑' })
  await expect(note).toBeVisible({ timeout: 30_000 })
  await note.click()
  await newestInView(page)
})

test('[GEN-105] the results stand where they were left when one comes back from another station', async ({ page, request }) => {
  for (const words of ['a harbour', 'a mill', 'a bridge', 'a well']) await makeSheet(request, words, 4)
  await open(page)
  await results(page)
  const place = () => list(page).evaluate((element) => element.scrollTop)
  await expect(list(page).locator('[data-fit]').first()).toBeVisible()
  await list(page).evaluate((element) => (element.scrollTop = 500))
  await expect.poll(place).toBe(500)
  for (const other of ['Library', 'Settings']) {
    await goTo(page, other)
    await station(page, 'Generate').click()
    await expect(list(page).locator('[data-fit]').first()).toBeVisible()
    await page.waitForTimeout(300) // the sizes of the tiles have settled
    expect(await place(), other).toBe(500)
  }
})

test('[GEN-108] beside a pinned batch too the results stand where they were left', async ({ page, request }) => {
  for (const [words, count] of [['a barn', 6], ['a gate', 4], ['a lane', 6], ['a pond', 4], ['a roof', 2]] as const) await makeSheet(request, words, count)
  const all = await sheets(request)
  expect((await request.post('/nyxdiffusion/library/pin', { data: { sheet: all[2].id } })).ok()).toBe(true)
  // On a busy machine the new size of a list is told some frames after the panel beside it came.
  await page.addInitScript(() => {
    const Real = window.ResizeObserver
    window.ResizeObserver = class extends Real {
      constructor(told: ResizeObserverCallback) {
        super((entries, watch) => void setTimeout(() => told(entries, watch), 80))
      }
    }
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await results(page)
  const beside = page.locator('main .scroll-thin').filter({ has: page.locator('[data-sheet]') }).last()
  await expect(page.locator('.nx-pinned')).toBeVisible()
  await expect(beside.locator('[data-fit]').first()).toBeVisible()
  await page.waitForTimeout(400)
  await beside.evaluate((element) => (element.scrollTop = 1100))
  for (const other of ['Library', 'Settings', 'Library']) {
    await goTo(page, other)
    await station(page, 'Generate').click()
    await expect(beside.locator('[data-fit]').first()).toBeVisible()
    await page.waitForTimeout(500) // the sizes of the tiles have settled
    expect(await beside.evaluate((element) => element.scrollTop), other).toBe(1100)
  }
  expect((await request.post('/nyxdiffusion/library/pin', { data: { sheet: '' } })).ok()).toBe(true)
})
