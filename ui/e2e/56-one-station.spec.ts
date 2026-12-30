import { expect, test, type Page } from '@playwright/test'

import { current, goTo, makeSheet, onResults, open, results, settled, splitFrame, station, tab } from './helpers'

// Remark 16: Compose and Pick are one station. The styles or the results in the middle, the
// request and its button at the right.
const cards = (page: Page) => page.getByRole('searchbox', { name: 'Find a style' })
const words = (page: Page) => page.locator('aside').getByLabel('Prompt', { exact: true })
const count = (page: Page) => page.locator('aside [aria-label="Batch count"]')

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('one station: Pick is gone from the rail, the middle turns from styles to results and back', async ({ page, request }) => {
  await makeSheet(request, 'a jug', 2)
  await open(page)
  await expect(station(page, 'Pick')).toHaveCount(0)
  await goTo(page, 'Generate')
  await expect(cards(page)).toBeVisible()
  await words(page).fill('a jug on a table')
  await tab(page, 'Results').click()
  await expect(cards(page)).toHaveCount(0)
  await expect(page.locator('[data-tile]').first()).toBeVisible()
  // The request stays beside the results.
  await expect(words(page)).toHaveValue('a jug on a table')
  // Kept over a reload.
  await page.reload()
  await onResults(page)
  // A pack pressed in the list at the left shows its styles.
  await page.getByRole('navigation', { name: 'Style packs' }).getByRole('button', { name: /^All categories \d+$/ }).click()
  await expect(tab(page, 'Styles')).toBeChecked()
  await expect(cards(page)).toBeVisible()
  // The styles are kept over a reload too, though there are pictures to show.
  await page.reload()
  await expect(tab(page, 'Styles')).toBeChecked()
})

test('More like this in the large view over another station does not leave it; the results wait', async ({ page, request }) => {
  await makeSheet(request, 'a tin cup', 1)
  await open(page)
  await goTo(page, 'Generate')
  await goTo(page, 'Library')
  await page.locator('[data-found]').first().dblclick()
  const large = page.getByRole('dialog', { name: 'Picture, large' })
  await expect(large).toBeVisible()
  const sent = page.waitForResponse((answer) => answer.url().includes('/nyxdiffusion/sheet') && answer.request().method() === 'POST')
  await page.keyboard.press('m')
  await sent
  await settled(request)
  await page.keyboard.press('Escape')
  await expect(large).toHaveCount(0)
  await expect(current(page)).toHaveText('Library')
  await station(page, 'Generate').click()
  await onResults(page)
  await settled(request)
})

test('made with Ctrl+Enter, it shows in the results at once', async ({ page, request }) => {
  await open(page)
  await goTo(page, 'Generate')
  await count(page).fill('1')
  await words(page).fill('a lone pear')
  const sent = page.waitForRequest((asked) => asked.url().endsWith('/nyxdiffusion/sheet') && asked.method() === 'POST')
  await words(page).press('Control+Enter')
  expect((await sent).postDataJSON().request.count).toBe(1)
  await onResults(page)
  await expect(page.locator('main section > header').first()).toContainText('a lone pear')
  await settled(request)
})

test('nothing to make: Ctrl+Enter sends nothing', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  let asked = 0
  page.on('request', (one) => { if (one.url().endsWith('/nyxdiffusion/sheet')) asked++ })
  await words(page).fill('')
  await expect(page.locator('aside').getByRole('button', { name: /^Generate / })).toBeDisabled()
  await words(page).press('Control+Enter')
  await page.waitForTimeout(300)
  expect(asked).toBe(0)
  await expect(tab(page, 'Styles')).toBeChecked()
})

test('an editor lies over the middle; a tab closes it', async ({ page }) => {
  await open(page)
  await results(page)
  // The request comes back from the last sheet: it may have regions already.
  const there = page.locator('aside').getByRole('button', { name: 'Open the regions', exact: true })
  if (await there.count()) await there.first().click()
  else await splitFrame(page)
  await expect(page.getByRole('button', { name: 'Close the regions' }).first()).toBeVisible()
  await expect(tab(page, 'Results')).not.toBeChecked()
  await tab(page, 'Results').click()
  await expect(page.getByRole('button', { name: 'Open the regions' }).first()).toBeVisible()
  await onResults(page)
})

test('a page or a setup from before opens on the results where it said Pick', async ({ page, request }) => {
  await makeSheet(request, 'a jar', 1)
  await page.addInitScript("sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'pick' }))")
  await open(page)
  await onResults(page)
  await page.addInitScript("localStorage.setItem('nyxdiffusion.middle', 'styles'); sessionStorage.removeItem('nyxdiffusion.begun'); localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'library' }))")
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    await route.fulfill({ response: answer, json: { ...json, setup: { ...json.setup, start: 'pick' } } })
  })
  await page.reload()
  await onResults(page)
  await expect(current(page)).toHaveText('Generate')
})

test('the keys of a tile work on the one under the mouse; after the arrows, on the one with the focus', async ({ page, request }) => {
  await makeSheet(request, 'three paper kites', 3)
  await open(page)
  await onResults(page)
  const tiles = page.locator('[data-tile]')
  const said = (index: number, words: RegExp) => expect(tiles.nth(index)).toHaveAccessibleName(words)
  await tiles.nth(0).click()
  await said(0, /picked/)
  // Pressed last is the first tile, pointed at is the second.
  await tiles.nth(1).hover()
  await page.keyboard.press('x')
  await said(1, /rejected/)
  await said(0, /: picked/)
  await page.keyboard.press('x')
  await said(1, /press to pick/)
  await said(1, /^(?!.*rejected)/)
  // The arrows take the keys back to the focus, though the mouse still lies on the second.
  await tiles.nth(1).focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('x')
  await said(2, /rejected/)
  await said(1, /^(?!.*rejected)/)
  // Over the tile while a word is written: it goes into the field.
  await page.mouse.move(2, 2)
  const field = page.getByRole('textbox', { name: 'Prompt', exact: true })
  await field.fill('')
  await tiles.nth(1).hover()
  await page.keyboard.type('x')
  await expect(field).toHaveValue('x')
  await said(1, /^(?!.*rejected)/)
  // V opens it large; there X is of the large view, not of the tile under it.
  await field.blur()
  await tiles.nth(1).hover()
  await page.mouse.move(0, 0)
  await tiles.nth(1).hover()
  await page.keyboard.press('v')
  await expect(page.getByRole('button', { name: /^Close/ })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: /^Close/ })).toHaveCount(0)
})
