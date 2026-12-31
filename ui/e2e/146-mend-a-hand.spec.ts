import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, makeSheet, open, sheets } from './helpers'

/* A hand mended in Inpaint and Anatomy: its words, the whole of it, and a strength that leaves nothing of it. */

/** The words of the place, then those of the picture that is open (one of the tray). */
const HAND = /hand, five fingers, one thumb and four fingers, detailed hand, a \w+/

/** An empty tray: Fix opens a picture of it, and one left there by another test has other sides. */
async function clearTray(request: APIRequestContext) {
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  for (const { id } of tray) await request.post('/nyxdiffusion/mark', { data: { id, picked: false } })
}

/** The Fix station with a picture whose middle is a hand, as a detector would say it. */
async function withHand(page: Page, request: APIRequestContext, tool: string, fits = '', finds = ['hand']) {
  await clearTray(request)
  await makeSheet(request, 'a woman waving in a street', 1)
  const picture = (await sheets(request))[0].pictures[0] as unknown as { id: string; width: number; height: number; params: { steps: number } }
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    options.repaint.mask = { ...options.repaint.mask, finds }
    if (fits) options.repaint.fits = Object.fromEntries(options.models.map((name: string) => [name, fits]))
    await route.fulfill({ response: answer, json: options })
  })
  const [w, h] = [picture.width, picture.height]
  const box = [w * 0.3, h * 0.35, w * 0.7, h * 0.65].map(Math.round)
  const width = Math.round(Math.min(box[2] - box[0], box[3] - box[1]) / 3)
  const [x0, y0, x1, y1] = [box[0] + width / 2, box[1] + width / 2, box[2] - width / 2, box[3] - width / 2]
  const points = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0], [w / 2, y0 + width], [w / 2, y1 - width]]
  await page.route('**/nyxdiffusion/fix/places', (route) => route.fulfill({ json: { places: [{ what: 'hand', box, stroke: { points, width } }] } }))
  await page.setViewportSize({ width: 1000, height: 700 })
  await open(page)
  await goTo(page, 'Fix')
  await page.getByRole('button', { name: tool, exact: true }).click()
  return picture
}

/** A short stroke in the middle of the picture. */
async function stroke(page: Page, at = page.locator('[data-canvas] svg').first()) {
  const box = (await at.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5, { steps: 4 })
  await page.mouse.up()
}

test('[FIX-065] Inpaint: a part of a hand painted offers the whole of it, and an empty prompt says what goes in its place', async ({ page, request }) => {
  await withHand(page, request, 'Inpaint')
  const asked: { prompt: string; strokes: unknown[] }[] = []
  page.on('request', (one) => one.url().endsWith('/fix/repaint') && asked.push(one.postDataJSON()))
  const run = page.getByRole('button', { name: /^Inpaint · \d+ variants?$/ })
  await expect(run).toBeDisabled()
  await stroke(page)
  const hint = page.locator('[data-spot-hint]')
  await expect(hint).toContainText('Only a part of the hand is painted')
  await expect(hint).toContainText(HAND)
  await hint.getByRole('button', { name: 'Paint the whole hand' }).click()
  await expect(hint).not.toContainText('Only a part')
  await run.click()
  await expect.poll(() => asked.length).toBe(1)
  expect(asked[0].prompt).toMatch(HAND)
  expect(asked[0].strokes).toHaveLength(2)
  // The user's own words have the last say, and the whole hand is one step of Undo.
  await page.getByRole('textbox', { name: 'What should be here' }).fill('a fist')
  await expect(hint).toHaveCount(0)
})

test('[FIX-067] Anatomy: a hand painted over is mended with the words of a hand or the user’s, and erased only when asked', async ({ page, request }) => {
  const picture = await withHand(page, request, 'Anatomy')
  type Run = { job: { paint: string }; model: { prompt: string; picture: string; steps: number } }
  const asked: Run[] = []
  await page.route('**/nyxdiffusion/anatomy/run', async (route) => {
    asked.push(route.request().postDataJSON())
    await route.fulfill({ status: 400, json: { error: 'Not now.' } })
  })
  await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
  await stroke(page, page.locator('[data-canvas] img').first())
  await expect(page.locator('[data-spot-hint]')).toContainText('Only a part of the hand is painted')
  await expect(page.getByText(HAND)).toBeAttached()
  await page.getByRole('button', { name: /^Fix · 1 variant$/ }).click()
  await expect.poll(() => asked.length).toBe(1)
  expect([asked[0].job.paint, asked[0].model.steps]).toEqual(['mend', picture.params.steps])
  expect(asked[0].model.prompt).toMatch(HAND)
  expect(asked[0].model.picture, 'whose checkpoint it is drawn with').toMatch(/^[0-9a-f]{32}$/)
  await page.getByPlaceholder('e.g. an open hand, five fingers').fill('a closed fist')
  await page.getByRole('button', { name: /^Fix · 1 variant$/ }).click()
  await expect.poll(() => asked.length).toBe(2)
  expect(asked[1].model.prompt).toBe('a closed fist')
  // The way that gets the fingers right most often is offered where the hand was painted; erasing has no use for it.
  const tools = page.getByRole('navigation', { name: 'Tools of Anatomy' })
  await page.getByRole('button', { name: 'Take the 3D hand' }).click()
  await expect(tools.getByRole('button', { name: '3D model' })).toHaveAttribute('aria-pressed', 'true')
  await tools.getByRole('button', { name: 'Mask' }).click()
  await page.getByRole('radio', { name: 'Erase it' }).click()
  await expect(page.locator('[data-hand-model]')).toHaveCount(0)
  await page.getByRole('button', { name: /^Erase · 1 variant$/ }).click()
  await expect.poll(() => asked.length).toBe(3)
  expect(asked[2].job.paint).toBe('erase')
})

test('[FIX-079] Anatomy: Fix pressed before the hand under the paint is found waits for it, and goes with its words', async ({ page, request }) => {
  await withHand(page, request, 'Anatomy')
  let found = () => {}
  const looked = new Promise<void>((done) => (found = done))
  await page.route('**/nyxdiffusion/fix/places', async (route) => {
    await looked
    await route.fallback()
  })
  const asked: { model: { prompt: string } }[] = []
  await page.route('**/nyxdiffusion/anatomy/run', async (route) => {
    asked.push(route.request().postDataJSON())
    await route.fulfill({ status: 400, json: { error: 'Not now.' } })
  })
  await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
  await stroke(page, page.locator('[data-canvas] img').first())
  const fix = page.getByRole('button', { name: /^Fix · 1 variant$/ })
  await fix.click()
  await expect(page.getByText('Looking for a hand or a face in what is painted…')).toBeVisible()
  await expect(fix).toBeDisabled()
  expect(asked).toHaveLength(0)
  found()
  await expect.poll(() => asked.length).toBe(1)
  expect(asked[0].model.prompt).toMatch(HAND)
  await expect(fix).toBeEnabled()
  // The user's own words wait for nothing.
  await page.getByPlaceholder('e.g. an open hand, five fingers').fill('a closed fist')
  await fix.click()
  await expect.poll(() => asked.length).toBe(2)
})

test('[FIX-078] Anatomy: with no detector of hands the page says so, once something is painted', async ({ page, request }) => {
  await withHand(page, request, 'Anatomy', '', ['face'])
  await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
  await expect(page.locator('[data-no-hands]')).toHaveCount(0)
  await stroke(page, page.locator('[data-canvas] img').first())
  await expect(page.locator('[data-no-hands]')).toContainText('No hand detector is installed')
})

test('[FIX-068] Inpaint: a strength that keeps nothing of the spot makes it fit by itself, or warns', async ({ page, request }) => {
  await withHand(page, request, 'Inpaint', 'turns')
  const strength = page.getByRole('slider', { name: 'Denoising strength' })
  const fit = page.getByRole('switch', { name: /Fit what is around/ })
  const warned = page.locator('[data-from-nothing]')
  await strength.focus()
  await expect(fit).not.toBeChecked()
  await page.keyboard.press('End')
  await expect(fit).toBeChecked()
  await expect(warned).toHaveCount(0)
  await fit.click() // off by hand: it stays off, and says what comes of it
  await expect(fit).not.toBeChecked()
  await expect(warned).toContainText('Turn on “Fit what is around”')
  await fit.click()
  await strength.focus()
  for (let step = 0; step < 6; step += 1) await page.keyboard.press('ArrowLeft')
  await expect(fit).toBeChecked() // on by hand: it stays on
  await expect(warned).toHaveCount(0)
})

test('[FIX-069] Anatomy in Russian: what a painted spot is for is said by verbs, not by the names of the eraser and the station', async ({ page, request }) => {
  await clearTray(request)
  await makeSheet(request, 'a woman waving in a street', 1)
  const picture = (await sheets(request))[0].pictures[0] as unknown as { id: string }
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.addInitScript("localStorage.setItem('nyxdiffusion.language', 'ru')")
  await page.goto('/nyxdiffusion/ui')
  await page.getByRole('button', { name: 'Правка', exact: true }).first().click()
  await page.getByRole('button', { name: 'Анатомия', exact: true }).click()
  await page.getByRole('navigation', { name: 'Инструменты «Анатомии»' }).getByRole('button', { name: 'Маска' }).click()
  await expect(page.getByRole('radio', { name: 'Исправить', exact: true })).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Стереть', exact: true })).toBeVisible()
})
