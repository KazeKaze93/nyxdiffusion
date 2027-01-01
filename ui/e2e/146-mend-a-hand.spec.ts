import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { clearTray, goTo, makeSheet, open, sheets } from './helpers'

/* A hand mended in Inpaint and Anatomy: its words, the whole of it, and a strength that leaves nothing of it. */

/** The words of the place, then those of the picture that is open (one of the tray). */
const HAND = /hand, five fingers, one thumb and four fingers, detailed hand, a \w+/

/** The Fix station with a picture whose middle is a hand, as a detector would say it. */
async function withHand(page: Page, request: APIRequestContext, tool: string, fits = '', finds = ['hand'], made = 'a woman waving in a street', family = '', size = { width: 832, height: 1216 }) {
  await clearTray(request)
  // The size is given: the form keeps that of the file before, and how much of the hand the stroke covers goes by it.
  await makeSheet(request, made, 1, size)
  const picture = (await sheets(request))[0].pictures[0] as unknown as { id: string; width: number; height: number; params: { steps: number } }
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture.id, picked: true } })).ok()).toBe(true)
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    options.repaint.mask = { ...options.repaint.mask, finds }
    if (family) options.modelDefaults = Object.fromEntries(options.models.map((name: string) => [name, { ...options.modelDefaults?.[name], family }]))
    if (fits) options.repaint.fits = Object.fromEntries(options.models.map((name: string) => [name, fits]))
    await route.fulfill({ response: answer, json: options })
  })
  const [w, h] = [picture.width, picture.height]
  const box = [w * 0.35, h * 0.3, w * 0.65, h * 0.7].map(Math.round)
  // Room to spare around it, as segment.places gives a hand.
  const spare = 0.2 * Math.max(box[2] - box[0], box[3] - box[1])
  const width = Math.round((Math.min(box[2] - box[0], box[3] - box[1]) + 2 * spare) / 3)
  const [x0, y0, x1, y1] = [box[0] - spare + width / 2, box[1] - spare + width / 2, box[2] + spare - width / 2, box[3] + spare - width / 2]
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

test('[FIX-065] Inpaint: a part of a hand painted has the whole of it painted, with a way back, and an empty prompt says what goes in its place', async ({ page, request }) => {
  await withHand(page, request, 'Inpaint')
  const asked: { prompt: string; strokes: unknown[]; hand?: boolean }[] = []
  page.on('request', (one) => one.url().endsWith('/fix/repaint') && asked.push(one.postDataJSON()))
  const run = page.getByRole('button', { name: /^Inpaint · \d+ variants?$/ })
  await expect(run).toBeDisabled()
  await stroke(page)
  const hint = page.locator('[data-spot-hint]')
  const whole = hint.getByRole('switch', { name: 'Whole hand' })
  await expect(whole).toBeChecked()
  await expect(hint).toContainText(HAND)
  // Taken back it stays back, by the switch and by Undo; asked for again it is there.
  await whole.click()
  await expect(whole).not.toBeChecked()
  await page.waitForTimeout(600)
  await expect(whole).not.toBeChecked()
  await whole.click()
  await expect(whole).toBeChecked()
  await page.keyboard.press('Control+z')
  await expect(whole).not.toBeChecked()
  await page.keyboard.press('Control+y')
  await expect(whole).toBeChecked()
  await run.click()
  await expect.poll(() => asked.length).toBe(1)
  expect(asked[0].prompt).toMatch(HAND)
  expect(asked[0].strokes).toHaveLength(2)
  expect(asked[0].hand).toBe(true)
  // The user's own words have the last say.
  await page.getByRole('textbox', { name: 'What should be here' }).fill('a fist')
  await expect(hint).not.toContainText('The prompt is empty')
  await expect(page.getByRole('button', { name: 'Variant 1', exact: true })).toBeVisible()
  await hint.getByRole('switch', { name: 'More context around the hand' }).click()
  await run.click()
  await expect.poll(() => asked.length).toBe(2)
  expect([asked[1].prompt, asked[1].hand]).toEqual(['a fist', undefined])
})

test('[FIX-082] a hand painted for the most part is made whole too, with its room; a mask that covers both is left as it is', async ({ page, request }) => {
  await withHand(page, request, 'Inpaint')
  const asked: { strokes: unknown[] }[] = []
  page.on('request', (one) => one.url().endsWith('/fix/repaint') && asked.push(one.postDataJSON()))
  const brush = page.getByRole('slider', { name: 'Brush width' })
  const down = async (from: number, to: number) => {
    const box = (await page.locator('[data-canvas] svg').first().boundingBox())!
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * from)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * to, { steps: 6 })
    await page.mouse.up()
  }
  // A stroke of 0.21 of the width along a hand of 0.3 of it: about 70 % of the hand.
  await brush.focus()
  for (let step = 0; step < 30; step += 1) await page.keyboard.press('ArrowRight')
  await down(0.34, 0.66)
  const whole = page.locator('[data-spot-hint]').getByRole('switch', { name: 'Whole hand' })
  await expect(whole).toBeChecked()
  await page.waitForTimeout(600)
  await expect(whole, 'still a hand with the room around it painted').toBeChecked()
  await page.getByRole('button', { name: /^Inpaint · \d+ variants?$/ }).click()
  await expect.poll(() => asked.length).toBe(1)
  expect(asked[0].strokes).toHaveLength(2)
  // The whole of it and its room under the user's own brush: nothing is added, nothing taken away.
  await page.getByRole('button', { name: 'Variant 1', exact: true }).waitFor()
  await page.getByRole('group', { name: 'Variants made' }).getByRole('button', { name: 'Picture', exact: true }).click()
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await brush.focus()
  await page.keyboard.press('End')
  const box = (await page.locator('[data-canvas] svg').first().boundingBox())!
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.28)
  await page.mouse.down()
  for (const [x, y] of [[0.65, 0.28], [0.65, 0.5], [0.35, 0.5], [0.35, 0.72], [0.65, 0.72]]) await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 6 })
  await page.mouse.up()
  await expect(page.locator('[data-spot-hint]')).toBeVisible()
  await expect(whole).toHaveCount(0)
})

test('[FIX-083] a hand whose stroke leaves gaps stays a hand once the whole of it is painted', async ({ page, request }) => {
  // In a wide picture the stroke over the whole hand covers 88 % of it, and less than half of the paint is on the hand itself.
  await withHand(page, request, 'Inpaint', '', ['hand'], 'a woman waving in a street', '', { width: 1344, height: 768 })
  const asked: { strokes: unknown[]; hand?: boolean }[] = []
  page.on('request', (one) => one.url().endsWith('/fix/repaint') && asked.push(one.postDataJSON()))
  await stroke(page)
  const hint = page.locator('[data-spot-hint]')
  await expect(hint.getByRole('switch', { name: 'Whole hand' })).toBeChecked()
  await page.waitForTimeout(800) // the spot is measured anew with the hand painted
  await expect(hint.getByRole('switch', { name: 'Whole hand' })).toBeChecked()
  await expect(hint.getByRole('switch', { name: 'More context around the hand' })).toBeChecked()
  await page.getByRole('button', { name: /^Inpaint · \d+ variants?$/ }).click()
  await expect.poll(() => asked.length).toBe(1)
  expect([asked[0].strokes.length, asked[0].hand]).toEqual([2, true])
})

test('[FIX-067] Anatomy: a hand painted over is mended with the words of a hand or the user’s, and erased only when asked', async ({ page, request }) => {
  const picture = await withHand(page, request, 'Anatomy')
  type Run = { job: { paint: string; mask: unknown[] }; model: { prompt: string; picture: string; steps: number; hand?: boolean } }
  const asked: Run[] = []
  await page.route('**/nyxdiffusion/anatomy/run', async (route) => {
    asked.push(route.request().postDataJSON())
    await route.fulfill({ status: 400, json: { error: 'Not now.' } })
  })
  await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
  await stroke(page, page.locator('[data-canvas] img').first())
  await expect(page.locator('[data-spot-hint]').getByRole('switch', { name: 'Whole hand' })).toBeChecked()
  await expect(page.getByText(HAND)).toBeAttached()
  await page.getByRole('button', { name: /^Fix · 1 variant$/ }).click()
  await expect.poll(() => asked.length).toBe(1)
  expect([asked[0].job.paint, asked[0].model.steps, asked[0].job.mask.length, asked[0].model.hand]).toEqual(['mend', picture.params.steps, 2, true])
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
  expect([asked[2].job.paint, asked[2].model.hand]).toEqual(['erase', undefined])
})

for (const more of [false, true])
  test(`[FIX-101] Anatomy: a 3D hand taken before the painted hand is found${more ? ', and one more stroke,' : ''} leaves the whole of the old one painted`, async ({ page, request }) => {
    await withHand(page, request, 'Anatomy')
    let found = () => {}
    const looked = new Promise<void>((done) => (found = done))
    await page.route('**/nyxdiffusion/fix/places', async (route) => {
      await looked
      await route.fallback()
    })
    const asked: { job: { mask: { found?: boolean }[]; models: unknown[] }; model: { hand?: boolean } }[] = []
    await page.route('**/nyxdiffusion/anatomy/run', async (route) => {
      asked.push(route.request().postDataJSON())
      await route.fulfill({ status: 400, json: { error: 'Not now.' } })
    })
    const tools = page.getByRole('navigation', { name: 'Tools of Anatomy' })
    const picture = page.locator('[data-canvas] img').first()
    const begun = page.waitForRequest((one) => one.url().endsWith('/fix/places'))
    await tools.getByRole('button', { name: 'Mask' }).click()
    await stroke(page, picture)
    await begun
    await tools.getByRole('button', { name: '3D model' }).click()
    const box = (await picture.boundingBox())!
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.65)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4, { steps: 4 })
    await page.mouse.up()
    if (more) {
      await tools.getByRole('button', { name: 'Mask' }).click()
      await stroke(page, picture)
      await page.waitForTimeout(400)
    }
    found()
    await page.waitForTimeout(900)
    await page.getByRole('button', { name: /^Fix · 1 variant$/ }).click()
    await expect.poll(() => asked.length).toBe(1)
    expect(asked[0].job.models).toHaveLength(1)
    expect(asked[0].job.mask).toHaveLength(more ? 3 : 2)
    // [FIX-103] The box of the program's own is told apart from the strokes of the user.
    expect(asked[0].job.mask.filter((one) => one.found)).toHaveLength(1)
    expect(asked[0].model.hand, 'with its room').toBe(true)
    // Painted once it is the user's: taken back it stays back, and a stroke beside a placed hand adds nothing.
    await page.keyboard.press('Control+z')
    await page.waitForTimeout(600)
    await page.getByRole('button', { name: /^Fix · 1 variant$/ }).click()
    await expect.poll(() => asked.length).toBe(2)
    expect(asked[1].job.mask).toHaveLength(more ? 2 : 1)
    expect(asked[1].model.hand).toBeUndefined()
  })

test('[FIX-104] Anatomy: bones over a painted hand go with its room too', async ({ page, request }) => {
  await withHand(page, request, 'Anatomy')
  const asked: { job: { mask: { found?: boolean }[]; bones: { preset: string }[] }; model: { hand?: boolean } }[] = []
  await page.route('**/nyxdiffusion/anatomy/run', async (route) => {
    asked.push(route.request().postDataJSON())
    await route.fulfill({ status: 400, json: { error: 'Not now.' } })
  })
  const tools = page.getByRole('navigation', { name: 'Tools of Anatomy' })
  const picture = page.locator('[data-canvas] img').first()
  const looked = page.waitForResponse((one) => one.url().endsWith('/fix/places'))
  await tools.getByRole('button', { name: 'Mask' }).click()
  await stroke(page, picture)
  await looked
  await tools.getByRole('button', { name: 'Fan of five' }).click()
  const box = (await picture.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.65)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4, { steps: 4 })
  await page.mouse.up()
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /^Fix · 1 variant$/ }).click()
  await expect.poll(() => asked.length).toBe(1)
  expect(asked[0].job.bones.map((bone) => bone.preset)).toEqual(Array(5).fill('finger'))
  expect(asked[0].job.mask.filter((one) => one.found)).toHaveLength(1)
  expect(asked[0].model.hand, 'with its room').toBe(true)
})

test('[FIX-079] Anatomy: Fix pressed before the hand under the paint is found waits for it, and goes with its words', async ({ page, request }) => {
  await withHand(page, request, 'Anatomy')
  let found = () => {}
  const looked = new Promise<void>((done) => (found = done))
  await page.route('**/nyxdiffusion/fix/places', async (route) => {
    await looked
    await route.fallback()
  })
  const asked: { job: { mask: unknown[] }; model: { prompt: string } }[] = []
  await page.route('**/nyxdiffusion/anatomy/run', async (route) => {
    asked.push(route.request().postDataJSON())
    await route.fulfill({ status: 400, json: { error: 'Not now.' } })
  })
  await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
  await stroke(page, page.locator('[data-canvas] img').first())
  const fix = page.getByRole('button', { name: /^Fix · 1 variant$/ })
  await fix.click()
  await expect(page.getByText('Looking for a hand or face in the painted area…')).toBeVisible()
  await expect(fix).toBeDisabled()
  expect(asked).toHaveLength(0)
  found()
  await expect.poll(() => asked.length).toBe(1)
  expect(asked[0].model.prompt).toMatch(HAND)
  expect(asked[0].job.mask, 'the whole hand, painted while Fix waited').toHaveLength(2)
  await expect(fix).toBeEnabled()
  // The user's own words wait for nothing.
  await page.getByPlaceholder('e.g. an open hand, five fingers').fill('a closed fist')
  await fix.click()
  await expect.poll(() => asked.length).toBe(2)
})

const WORDS = 'hand, five fingers, one thumb and four fingers, detailed hand, '
for (const tool of ['Inpaint', 'Anatomy'])
  test(`[FIX-080] ${tool}: the tags about the whole picture are left out of the place of a hand, by name and with a way back`, async ({ page, request }) => {
    await withHand(page, request, tool, '', ['hand'], '1girl, solo, (cowboy shot:1.2), solo tent, red scarf, (upper body, soft light:1.1), full moon')
    if (tool === 'Anatomy') await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
    await stroke(page, page.locator(tool === 'Anatomy' ? '[data-canvas] img' : '[data-canvas] svg').first())
    const hint = page.locator('[data-spot-hint]')
    const out = hint.getByRole('switch', { name: 'Leave out: 1girl, solo, cowboy shot', exact: true })
    await expect(out).toBeChecked()
    await expect(hint).toContainText(`${WORDS}solo tent, red scarf, (upper body, soft light:1.1), full moon`)
    await out.click()
    await expect(hint).toContainText(`${WORDS}1girl, solo, (cowboy shot:1.2), solo tent`)
    await expect(hint.locator('[data-keeps-hand]')).toHaveCount(0)
  })

test('[FIX-105] a LoRA called by <lyco:> is taken out of the words for a hand, as one called by <lora:>', async ({ page, request }) => {
  await withHand(page, request, 'Inpaint', '', ['hand'], 'red scarf, <lyco:soft_ink:0.6>, <lora:bold_ink:0.5>, full moon')
  await stroke(page)
  const hint = page.locator('[data-spot-hint]')
  await expect(hint).toContainText(`${WORDS}red scarf, full moon`)
  await expect(hint).not.toContainText('ink')
})

test('[FIX-080] a prompt in sentences is left whole, and an Anima model is said to keep the fingers', async ({ page, request }) => {
  await withHand(page, request, 'Inpaint', '', ['hand'], 'A woman waves from the far side of a street, full body, solo', 'anima')
  await stroke(page)
  const hint = page.locator('[data-spot-hint]')
  await expect(hint).toContainText(`${WORDS}A woman waves from the far side of a street, full body, solo`)
  await expect(hint.locator('[data-left-out]')).toHaveCount(0)
  await expect(hint.locator('[data-keeps-hand]')).toContainText('3D hand')
})

test('[FIX-078] Anatomy: with no detector of hands the page says so, once something is painted', async ({ page, request }) => {
  await withHand(page, request, 'Anatomy', '', ['face'])
  await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
  await expect(page.locator('[data-no-hands]')).toHaveCount(0)
  await stroke(page, page.locator('[data-canvas] img').first())
  await expect(page.locator('[data-no-hands]')).toContainText('No hand detector is installed')
})

test('[FIX-084] Inpaint: with no detector of hands the page says so, once something is painted over, and not where it is removed', async ({ page, request }) => {
  await withHand(page, request, 'Inpaint', '', ['face'])
  await expect(page.locator('[data-tool-panel] aside').getByRole('radio', { name: 'Redraw it' })).toBeVisible()
  await expect(page.locator('[data-no-hands]')).toHaveCount(0)
  await stroke(page)
  await expect(page.locator('[data-no-hands]')).toContainText('No hand detector is installed')
  await page.locator('[data-tool-panel] aside').getByRole('radio', { name: 'Remove it' }).click()
  await expect(page.locator('[data-no-hands]')).toHaveCount(0)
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

for (const tool of ['Inpaint', 'Anatomy'])
  test(`[FIX-102] ${tool}: on Anima a hand is made to fit what is around it by itself, with the switch as the way back; on others nothing changes`, async ({ page, request }) => {
    const asked: Record<string, unknown>[] = []
    await page.route(tool === 'Inpaint' ? '**/nyxdiffusion/fix/repaint' : '**/nyxdiffusion/anatomy/run', async (route) => {
      const body = route.request().postDataJSON()
      asked.push(tool === 'Inpaint' ? { fit: body.inpaint ?? false } : { fit: body.model.fit ?? false })
      await route.fulfill({ status: 400, json: { error: 'Not now.' } })
    })
    const fit = page.getByRole('switch', { name: /Fit what is around/ })
    const run = page.getByRole('button', { name: /^(Inpaint|Fix) · \d+ variants?$/ })
    const paint = async () => {
      if (tool === 'Anatomy') await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: 'Mask' }).click()
      await stroke(page, tool === 'Anatomy' ? page.locator('[data-canvas] img').first() : undefined)
      await expect(page.locator('[data-spot-hint]')).toBeVisible()
    }
    await withHand(page, request, tool, 'turns', ['hand'], 'a woman waving in a street', 'anima')
    if (tool === 'Inpaint') await expect(fit).not.toBeChecked() // no hand yet: as the user left it
    await paint()
    await expect(fit).toBeChecked()
    await run.click()
    await expect.poll(() => asked.at(-1)).toEqual({ fit: true })
    await fit.click()
    await expect(fit).not.toBeChecked()
    await run.click()
    await expect.poll(() => asked.at(-1)).toEqual({ fit: false })
    if (tool === 'Anatomy') {
      // Under a 3D hand it does nothing for the better: not offered there, and not sent.
      await fit.click()
      await page.getByRole('navigation', { name: 'Tools of Anatomy' }).getByRole('button', { name: '3D model' }).click()
      const box = (await page.locator('[data-canvas] img').first().boundingBox())!
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.65)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4, { steps: 4 })
      await page.mouse.up()
      await expect(fit).toHaveCount(0)
      const before = asked.length
      await run.click()
      await expect.poll(() => asked.slice(before)).toEqual([{ fit: false }])
      return
    }
    // Another family that can fit keeps the switch as it was left.
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await withHand(page, request, tool, 'turns', ['hand'], 'a woman waving in a street', 'krea2')
    await paint()
    await expect(fit).not.toBeChecked()
  })
