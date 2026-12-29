import { expect, test, type Page } from '@playwright/test'

import { open, results, sheets } from './helpers'

// Remarks 18m–18o: the tray's thumbnails and its one open picture, the short Hires fix button and
// its panel, the large view's place, seed and bar.
const button = (page: Page) => page.getByRole('button', { name: /^Hires fix: / })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Hires fix' })

/** A batch of a size, its first `picked` pictures put in the tray; nothing else in it. */
async function batch(page: Page, width: number, height: number, count = 2, picked = 1, alone = true) {
  const { request } = page
  if (alone) {
    const { tray } = await (await request.get('/nyxdiffusion/library')).json()
    for (const one of tray) await request.post('/nyxdiffusion/mark', { data: { id: one.id, picked: false } })
  }
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const known = new Set((await sheets(request)).map((sheet) => sheet.id))
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a pier', width, height, count, cards: [], refs: [] } } })).ok()).toBe(true)
  await expect.poll(async () => (await sheets(request)).find((sheet) => !known.has(sheet.id))?.pictures.length, { timeout: 30_000 }).toBe(count)
  const pictures = (await sheets(request)).find((sheet) => !known.has(sheet.id))!.pictures
  for (const one of pictures.slice(0, picked)) expect((await request.post('/nyxdiffusion/mark', { data: { id: one.id, picked: true } })).ok()).toBe(true)
  return pictures
}

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('the button says how large the picked pictures come out, not the next request', async ({ page }) => {
  await batch(page, 512, 768)
  await open(page)
  await results(page)
  const scale = Number(((await button(page).textContent()) ?? '').match(/×([\d.]+)/)![1])
  const side = (value: number) => Math.round((value * scale) / 8) * 8
  await expect(button(page)).toContainText(`×${scale} · ${side(512)} × ${side(768)}`)
  await button(page).click()
  await expect(panel(page)).toContainText('Changes are saved automatically')
  await expect(panel(page)).toContainText(`512 × 768 →${side(512)} × ${side(768)}`)
  await panel(page).getByRole('spinbutton', { name: 'Upscale by' }).fill('3')
  await expect(button(page)).toContainText('×3 · 1536 × 2304')

  // Pictures of two sizes have no one size: only by how much.
  await batch(page, 640, 640, 1, 1, false)
  await page.reload()
  await expect(button(page)).toContainText('×3')
  await button(page).click()
  await expect(panel(page)).toContainText('The picked pictures are of several sizes')
  // Reset takes the scale of the start back.
  await panel(page).getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(button(page)).toContainText(`×${scale}`)
  await expect(panel(page).getByRole('button', { name: 'Reset', exact: true })).toBeDisabled()
})

test('Enlarge only says that the details still change the picture, unless they are off', async ({ page }) => {
  await batch(page, 512, 512)
  // The fake host has no detailers: these are said to be there.
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const step = (name: string) => ({ name, model: `${name}.pt`, confidence: 0.5, strength: 0.3, limits: { confidence: [0, 1], strength: [0, 1] } })
    await route.fulfill({ response: answer, json: { ...(await answer.json()), detail: [step('parts'), step('face'), step('mine')] } })
  })
  await open(page)
  await results(page)
  await button(page).click()
  const only = panel(page).locator('#finish-enlarge-only')
  const details = panel(page).locator('#finish-details')
  const was = await details.getAttribute('aria-checked')
  if (was !== 'true') await details.click()
  await expect(panel(page)).not.toContainText('Details still run')
  await only.click()
  await expect(button(page)).toContainText('enlarge only')
  await expect(panel(page)).toContainText('Details still run: they may change body parts, face, mine.')
  await details.click()
  await expect(panel(page)).not.toContainText('Details still run')
  await only.click()
  if (was === 'true') await details.click()
  // The detailers are named in words, one of the host's own by its name.
  for (const name of ['body parts', 'face', 'mine']) await expect(panel(page).getByRole('checkbox', { name, exact: true })).toBeVisible()
})

test('[GEN-119] how many places of a picture the details take at most is said', async ({ page }) => {
  await batch(page, 512, 512)
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const step = (name: string, most: number) => ({ name, most, model: `${name}.pt`, confidence: 0.5, strength: 0.3, limits: { confidence: [0, 1], strength: [0, 1] } })
    await route.fulfill({ response: answer, json: { ...(await answer.json()), detail: [step('face', 6), step('hands', 2)] } })
  })
  await open(page)
  await results(page)
  await button(page).click()
  await expect(panel(page)).toContainText('The most in one picture, the surest first: face 6, hands 2.')
})

test('the tray: thumbnails to look at, the open picture in the colour of picking', async ({ page }) => {
  await batch(page, 512, 768)
  await open(page)
  await results(page)
  const thumb = page.locator('footer').getByRole('button', { name: /^Seed / }).first()
  const box = (await thumb.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(48)
  expect(box.height).toBeLessThanOrEqual(52)
  await expect(thumb).not.toHaveClass(/ring-chosen/)
  await thumb.click()
  await expect(page.getByRole('dialog', { name: 'Picture, large' })).toBeVisible()
  await expect(page.locator('footer button.ring-chosen')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.locator('footer button.ring-chosen')).toHaveCount(0)
})

test('the large view: its place, its size, the seed copied, the bar hidden and back', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await batch(page, 512, 768, 3, 0)
  await open(page)
  await results(page)
  await page.locator('.tile-box').first().locator('[data-tile]').dblclick()
  const large = page.getByRole('dialog', { name: 'Picture, large' })
  await expect(large).toContainText('1 / 3')
  await expect(large).toContainText(/\d+% · 512 × 768/)
  const copy = large.getByRole('button', { name: /^Copy the seed \d+$/ })
  const seed = ((await copy.getAttribute('aria-label')) ?? '').match(/\d+/)![0]
  await copy.click()
  await expect(large.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await page.evaluate('navigator.clipboard.readText()')).toBe(seed)

  const close = large.getByRole('button', { name: /^Close/ })
  const height = async () => (await large.locator('img').first().boundingBox())!.height
  const before = await height()
  await large.getByRole('button', { name: 'Hide the bar' }).click()
  await expect(close).toBeHidden()
  expect(await height()).toBeGreaterThanOrEqual(before)
  // The keys work on without it.
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('h')
  await expect(large).toContainText('2 / 3')
  await page.keyboard.press('h')
  await large.getByRole('button', { name: 'Show the bar' }).click()
  await expect(close).toBeVisible()
  // Two beside each other keep their bar.
  await page.keyboard.press('h')
  await expect(close).toBeHidden()
  await page.keyboard.press('c')
  await page.keyboard.press('ArrowLeft')
  await expect(close).toBeVisible()
  await page.keyboard.press('c')
  await page.keyboard.press('h')
  await expect(close).toBeVisible()
  await page.keyboard.press('c')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('h')
  await expect(close).toBeVisible()
  // Opened again, the bar is there.
  await page.keyboard.press('c')
  await page.keyboard.press('h')
  await page.keyboard.press('Escape')
  await expect(large).toHaveCount(0)
  await page.locator('.tile-box').first().locator('[data-tile]').dblclick()
  await expect(close).toBeVisible()
})
