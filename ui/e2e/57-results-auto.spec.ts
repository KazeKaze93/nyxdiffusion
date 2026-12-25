import { expect, test, type Page } from '@playwright/test'

import { GAP, fitTiles } from '../src/lib/tiles'
import { makeSheet, open, results, settled } from './helpers'

const list = (page: Page) => page.locator('main .scroll-thin').first()
const sizes = (page: Page) => page.getByRole('group', { name: 'Size of the tiles' })
const batch = (page: Page, place: number) => list(page).locator('section').nth(place)

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('remark 18i: how many columns and how wide, by the count, the shape and the room', () => {
  // One: as high as its share of the window, or as wide as the window.
  expect(fitTiles(1, 1, 1000, 1000)).toEqual({ columns: 1, width: 720 })
  expect(fitTiles(1, 4, 1000, 1000)).toEqual({ columns: 1, width: 1000 })
  expect(fitTiles(2, 1, 1000, 1000)).toEqual({ columns: 2, width: 496 })
  // Three upright in a row; four square ones two by two; four upright ones in a wide window in a row.
  expect(fitTiles(3, 0.75, 1000, 800)?.columns).toBe(3)
  expect(fitTiles(4, 1, 1000, 1000)?.columns).toBe(2)
  expect(fitTiles(4, 0.75, 1600, 700)?.columns).toBe(4)
  // None is wider than the room, at any count.
  for (let count = 1; count <= 8; count++) {
    const fit = fitTiles(count, 0.78, 900, 900)!
    expect(fit.columns * fit.width + GAP * (fit.columns - 1)).toBeLessThanOrEqual(900)
  }
  // The plain grid: nine or more, none, a shape not known, a window too small.
  for (const [count, ratio, width, height] of [[9, 1, 1000, 1000], [0, 1, 1000, 1000], [1, 0, 1000, 1000], [1, NaN, 1000, 1000], [8, 1, 300, 200], [1, 1, 100, 1000], [1, 1, 1000, 0]])
    expect(fitTiles(count, ratio, width, height)).toBeNull()
})

test('remark 18i: Auto shows the newest batch large and the older one small; a size of its own is kept', async ({ page, request }) => {
  await makeSheet(request, 'an older pair', 2)
  await makeSheet(request, 'the newest one', 1)
  await open(page)
  await results(page)
  await expect(sizes(page).getByRole('button', { name: 'Auto' })).toHaveAttribute('aria-pressed', 'true')
  await expect(batch(page, 0).locator('[data-fit]')).toHaveAttribute('data-fit', '1')
  await expect(batch(page, 1).locator('[data-fit]')).toHaveCount(0)
  const room = (await list(page).boundingBox())!
  const large = (await batch(page, 0).locator('.tile-box').boundingBox())!
  const small = (await batch(page, 1).locator('.tile-box').first().boundingBox())!
  expect(large.height).toBeLessThanOrEqual(room.height * 0.72 + 1)
  expect(large.width).toBeGreaterThan(small.width * 1.5)
  // In the middle, and the whole picture instead of the small one.
  expect(Math.abs(large.x + large.width / 2 - (room.x + room.width / 2))).toBeLessThan(12)
  await expect(batch(page, 0).locator('img')).toHaveAttribute('src', /\/full/)
  await expect(batch(page, 1).locator('img').first()).toHaveAttribute('src', /\/thumb/)

  await sizes(page).getByRole('button', { name: 'M', exact: true }).click()
  await expect(list(page).locator('[data-fit]')).toHaveCount(0)
  await page.reload()
  await results(page)
  await expect(sizes(page).getByRole('button', { name: 'M', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await sizes(page).getByRole('button', { name: 'Auto' }).click()
  await expect(batch(page, 0).locator('[data-fit]')).toHaveCount(1)
})

test('remark 18i: more than eight are a plain grid', async ({ page, request }) => {
  await makeSheet(request, 'nine of them', 9)
  await open(page)
  await results(page)
  await expect(batch(page, 0).locator('.tile-box')).toHaveCount(9)
  await expect(list(page).locator('[data-fit]')).toHaveCount(0)
})

test('remark 18k: the tile being made says the picture, the step and the share; the button adds to the queue', async ({ page, request }) => {
  await makeSheet(request, 'before it', 1)
  // The test engine counts no steps: the running job is given some, then none. It is of two
  // pictures, only one of which is ever made: a tile waits however soon the first arrives.
  let counted = true
  let held = true
  let share = 0
  await page.route('**/nyxdiffusion/jobs', async (route) => {
    const answer = await route.fetch()
    const body = await answer.json()
    const last = body.jobs.filter((job: { kind: string }) => job.kind === 'sheet').at(-1)
    if (held && last) Object.assign(last, { state: 'running', done: 1, total: 2, progress: share, ...(counted && share ? { step: 13, steps: 25 } : {}) })
    await route.fulfill({ response: answer, json: body })
  })
  await open(page)
  await results(page)
  const main = page.locator('aside').getByRole('button', { name: /^(Generate|Add) \d+/ })
  await page.locator('aside textarea').first().fill('a harbour')
  await page.locator('aside input[type=number]').last().fill('1')
  await main.click()
  const bar = list(page).getByRole('progressbar', { name: 'Generating' })
  await expect(list(page).getByText('2 of 2 · getting ready')).toBeVisible()
  share = 0.76
  await expect(bar).toHaveAttribute('aria-valuenow', '76')
  await expect(list(page).getByText('2 of 2 · step 13 of 25 · 76%')).toBeVisible()
  // The only sign of it: no line along the top.
  await expect(page.getByRole('progressbar')).toHaveCount(1)
  await expect(main).toHaveText('Add to the queue')
  counted = false
  await expect(list(page).getByText('2 of 2 · 76%')).toBeVisible()
  // With the styles on show there is no tile to say it: the station's sign does.
  await page.getByLabel('What the middle shows').getByRole('radio', { name: /^Styles/ }).click()
  await expect(page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name: 'Generate', exact: true })).toHaveAttribute('title', /76% done/)
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  held = false
  await settled(request)
  await expect(main).toHaveText('Generate')
})

test('marks made fast one after the other: a late answer to an earlier one does not undo the last', async ({ page, request }) => {
  await makeSheet(request, 'marked fast', 1)
  await open(page)
  await results(page)
  // Every answer is slow: each comes after the marks that followed.
  const sent: boolean[] = []
  await page.route('**/nyxdiffusion/mark', async (route) => {
    sent.push(route.request().postDataJSON().picked)
    const answer = await route.fetch()
    await new Promise((done) => setTimeout(done, 500))
    await route.fulfill({ response: answer })
  })
  const tile = batch(page, 0).locator('[data-tile]')
  await tile.click()
  await expect(tile).toHaveAttribute('aria-pressed', 'true')
  await tile.click()
  await expect(tile).toHaveAttribute('aria-pressed', 'false')
  await tile.click()
  await tile.click()
  await expect(tile).toHaveAttribute('aria-pressed', 'false')
  // From here on it stays so: an answer to one of the earlier marks says "picked", no longer so.
  await page.evaluate(`{
    const tile = document.querySelector('main [data-tile]')
    window.seen = []
    new MutationObserver(() => window.seen.push(tile.getAttribute('aria-pressed'))).observe(tile, { attributeFilter: ['aria-pressed'] })
  }`)
  await expect.poll(() => sent).toEqual([true, false, true, false])
  await page.waitForTimeout(700)
  expect(await page.evaluate('window.seen')).toEqual([])
  await page.reload()
  await results(page)
  await expect(tile).toHaveAttribute('aria-pressed', 'false')
})
