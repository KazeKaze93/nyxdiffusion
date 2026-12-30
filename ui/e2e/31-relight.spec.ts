import { expect, test, type Page } from '@playwright/test'

import { notice, open, settled, sheets } from './helpers'

// Relight in Fix (relight.rs, relight_preview / relight_keep / relight_words in lib.rs): the
// picture lit anew by its depth with no model, kept as a version; or finished by the edit model
// (the fake host's "fake-edit.safetensors") as Change's variants.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.getByRole('complementary', { name: 'Relight' })
const START = { from: 135, height: 35, colour: '#ffd6a0', strength: 60, ambient: 50, relief: 50 }

async function picked(page: Page, prompt: string) {
  const { request } = page
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt, count: 1, cards: [], refs: [] } } })
  expect(answer.ok()).toBe(true)
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id as string
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  await page.addInitScript(`sessionStorage.setItem('nyxdiffusion.begun', '1'); window.localStorage.setItem('nyxdiffusion.station', JSON.stringify({ station: 'fix', fixing: '${id}' }))`)
  await open(page)
  await page.getByRole('group', { name: 'Tool of the Fix station' }).getByRole('button', { name: 'Relight', exact: true }).click()
  return id
}

test('Relight: nothing asked until the light moves, a colour and the dial, the preview, Keep', async ({ page, request }) => {
  let previews = 0
  page.on('request', (call) => {
    if (call.url().endsWith('/nyxdiffusion/relight/preview')) previews++
  })
  const id = await picked(page, 'a lighthouse on a cliff')
  const side = panel(page)
  const shown = page.getByTestId('light-shown')
  const keep = page.locator('header').getByRole('button', { name: 'Keep', exact: true })
  const finish = side.getByRole('button', { name: /^Apply light · \d+ variants?$/ })
  await expect(side).toContainText('Move the light to see it on the picture.')
  // The edit model, and IC-Light's file after it; the edit model chosen at first.
  await expect(side.getByRole('combobox', { name: 'Edit model' })).toContainText('fake-edit')
  await expect(finish).toBeDisabled()
  await expect(keep).toBeDisabled()
  await expect(side.getByRole('button', { name: 'Start again' })).toBeDisabled()
  await expect(shown).toHaveAttribute('src', /\/image\//)
  expect(previews).toBe(0)

  // A colour: the preview asked with the light it starts with, that colour in it.
  let sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/relight/preview'))
  await side.getByRole('button', { name: 'Cool' }).click()
  expect((await sent).postDataJSON()).toEqual({ id, source: id, light: { ...START, colour: '#9fc4ff' } })
  await expect(side.getByRole('button', { name: 'Cool' })).toHaveAttribute('aria-pressed', 'true')
  await expect(shown).toHaveAttribute('src', /^blob:/)
  await expect(finish).toBeEnabled()
  await expect(keep).toBeEnabled()

  // The dial: its left edge is a light from the left, low; its middle straight in front.
  const dial = page.getByTestId('light-dial')
  const box = (await dial.boundingBox())!
  sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/relight/preview') && call.postDataJSON().light.from === 180)
  await page.mouse.click(box.x + 2, box.y + box.height / 2)
  const left = (await sent).postDataJSON().light
  expect(left.from).toBe(180)
  expect(left.height).toBeLessThan(12)
  sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/relight/preview') && call.postDataJSON().light.height === 90)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  expect((await sent).postDataJSON().light.height).toBe(90)
  // A slider by its keys.
  sent = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/relight/preview') && call.postDataJSON().light.relief === 52)
  await side.getByRole('slider').nth(4).focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  expect((await sent).postDataJSON().light.relief).toBe(52)

  // Keep: a new version with the light, made by the tool.
  await keep.click()
  await expect(notice(page)).toContainText('Kept.')
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const entry = tray.find((one: { id: string }) => one.id === id)
  expect(entry.final).toBeTruthy()
  const { versions } = await (await request.get(`/nyxdiffusion/picture/versions?id=${id}`)).json()
  expect(versions.at(-1).tool).toBe('relight')
  // Kept: the tool starts again from the new version, nothing unkept.
  await expect(keep).toBeDisabled()
  await expect(side).toContainText('Move the light to see it on the picture.')
})

test('Relight: more lights, each set on its own, told to the model together', async ({ page, request }) => {
  const id = await picked(page, 'a vase')
  const side = panel(page)
  const lights = side.getByRole('list', { name: 'Lights' })
  const preview = (check: (light: typeof START & { more?: object[] }) => boolean) =>
    page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/relight/preview') && check(call.postDataJSON().light))
  await expect(lights.getByRole('button', { name: 'Light 1', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(side.getByRole('button', { name: 'Remove light 2' })).toHaveCount(0)
  // Added: across from the first, cool, and set from then on.
  let sent = preview((light) => !!light.more)
  await side.getByRole('button', { name: 'Add a light' }).click()
  expect((await sent).postDataJSON().light).toEqual({ ...START, more: [{ from: 315, height: 35, colour: '#9fc4ff', strength: 40 }] })
  await expect(lights.getByRole('button', { name: 'Light 2', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('light-dot-2')).toBeVisible()
  // The dial and a colour move the second light; the first stays.
  const box = (await page.getByTestId('light-dial').boundingBox())!
  sent = preview((light) => light.more?.[0] !== undefined && (light.more[0] as { from: number }).from === 0)
  await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2)
  let light = (await sent).postDataJSON().light
  expect([light.from, light.more[0].from, light.more[0].height < 12]).toEqual([135, 0, true])
  sent = preview((light) => (light.more?.[0] as { colour: string } | undefined)?.colour === '#ff9a5a')
  await side.getByRole('button', { name: 'Sunset' }).click()
  expect((await sent).postDataJSON().light.colour).toBe('#ffd6a0')
  // A third, then no more to add.
  await side.getByRole('button', { name: 'Add a light' }).click()
  await expect(lights.getByRole('button', { name: 'Light 3', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(side.getByRole('button', { name: 'Add a light' })).toHaveCount(0)
  // Back to the first: its own colour on show.
  await lights.getByRole('button', { name: 'Light 1', exact: true }).click()
  await expect(side.getByRole('button', { name: 'Warm' })).toHaveAttribute('aria-pressed', 'true')
  // The second taken away: the third becomes the second.
  await lights.getByRole('button', { name: 'Light 2', exact: true }).click()
  sent = preview((light) => light.more?.length === 1)
  await side.getByRole('button', { name: 'Remove light 2' }).click()
  light = (await sent).postDataJSON().light
  expect(light.more).toEqual([{ from: 315, height: 35, colour: '#9fc4ff', strength: 40 }])
  await expect(lights.getByRole('button', { name: 'Light 3', exact: true })).toHaveCount(0)
  await expect(lights.getByRole('button', { name: 'Light 1', exact: true })).toHaveAttribute('aria-pressed', 'true')
  // The model told both lights; the version kept first holds both.
  const kept = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/relight/keep'))
  const asked = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/instruct'))
  await side.getByRole('button', { name: /^Apply light · \d+ variants?$/ }).click()
  expect((await asked).postDataJSON().words).toBe(
    'Make the lighting look natural and believable, as it is lit now: a pale orange light coming from the upper left and a pale blue light coming from the lower right. Keep everything else as it is.',
  )
  expect((await kept).postDataJSON().light.more).toEqual([{ from: 315, height: 35, colour: '#9fc4ff', strength: 40 }])
  await settled(request)
  const { versions } = await (await request.get(`/nyxdiffusion/picture/versions?id=${id}`)).json()
  expect(versions.some((version: { tool: string }) => version.tool === 'relight')).toBe(true)
  // Start again: one light.
  await lights.getByRole('button', { name: 'Light 2', exact: true }).click()
  await side.getByRole('button', { name: 'Sunset' }).click()
  await side.getByRole('button', { name: 'Start again' }).click()
  await expect(lights.getByRole('button', { name: 'Light 2', exact: true })).toHaveCount(0)
})

test('Relight: light painted by hand, a stroke taken back, told to the model', async ({ page }) => {
  await picked(page, 'a teapot')
  const side = panel(page)
  type Painted = { points: [number, number][]; size: number; colour: string }[]
  const preview = (check: (painted: Painted | undefined) => boolean) =>
    page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/relight/preview') && check(call.postDataJSON().light.painted))
  await expect(page.getByTestId('light-paint')).toHaveCount(0)
  await side.getByRole('button', { name: 'Paint light' }).click()
  await expect(side.getByRole('button', { name: 'Stop painting' })).toHaveAttribute('aria-pressed', 'true')
  // A stroke across the middle of the picture, in the light's colour, the brush as set.
  const box = (await page.getByTestId('light-shown').boundingBox())!
  let sent = preview((painted) => painted?.length === 1)
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5)
  await page.mouse.down()
  for (let step = 1; step <= 6; step++) await page.mouse.move(box.x + box.width * (0.2 + step * 0.1), box.y + box.height * 0.5)
  await page.mouse.up()
  let painted = (await sent).postDataJSON().light.painted as Painted
  expect(painted[0].colour).toBe('#ffd6a0')
  expect(painted[0].size).toBe(0.06)
  expect(painted[0].points.length).toBeGreaterThan(3)
  expect(painted[0].points[0][0]).toBeCloseTo(0.2, 1)
  expect(painted[0].points.at(-1)![0]).toBeCloseTo(0.8, 1)
  expect(painted[0].points.every(([, y]) => Math.abs(y - 0.5) < 0.02)).toBe(true)
  // Another colour and a bigger brush: a second stroke, a dot.
  await side.getByRole('button', { name: 'Cool' }).click()
  // The brush: the slider after Relief's.
  const brush = side.getByRole('slider').nth(5)
  await brush.focus()
  await page.keyboard.press('ArrowRight')
  sent = preview((painted) => painted?.length === 2)
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.2)
  painted = (await sent).postDataJSON().light.painted as Painted
  expect(painted[1]).toEqual({ points: [[expect.closeTo(0.5, 1), expect.closeTo(0.2, 1)]], size: 0.07, colour: '#9fc4ff' })
  // Taken back: the first stays; the model told of the painted light.
  sent = preview((painted) => painted?.length === 1)
  await side.getByRole('button', { name: 'Undo a stroke' }).click()
  await sent
  const asked = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/instruct'))
  await side.getByRole('button', { name: /^Apply light · \d+ variants?$/ }).click()
  expect((await asked).postDataJSON().words).toContain('Some places glow brighter in a pale orange light, as painted.')
  // Cleared: no painting left; Start again turns the painting off.
  await settled(page.request)
  await side.getByRole('button', { name: 'Stop painting' }).click()
  await side.getByRole('button', { name: 'Paint light' }).click()
  // The light finished stays as it was set, its stroke too: a new one is the second.
  sent = preview((painted) => painted?.length === 2)
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3)
  await sent
  sent = preview((painted) => painted === undefined)
  await side.getByRole('button', { name: 'Clear the painting' }).click()
  await sent
  await expect(side.getByRole('button', { name: 'Clear the painting' })).toHaveCount(0)
  await side.getByRole('button', { name: 'Start again' }).click()
  await expect(side.getByRole('button', { name: 'Paint light' })).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByTestId('light-paint')).toHaveCount(0)
})

test('Relight: finished by the edit model, a variant kept', async ({ page, request }) => {
  const id = await picked(page, 'a kettle')
  const side = panel(page)
  await side.getByRole('button', { name: 'Sunset' }).click()
  // Two variants: one more than the first time's one.
  await side.getByRole('button', { name: 'Variants: more' }).click()
  const finish = side.getByRole('button', { name: 'Apply light · 2 variants' })
  const kept = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/relight/keep'))
  const asked = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/instruct'))
  await finish.click()
  expect((await kept).ok()).toBe(true)
  const body = (await asked).postDataJSON()
  expect(body).toEqual({ id, words: expect.stringMatching(/^Make the lighting look natural and believable, as it is lit now: an orange light coming from the upper left\. Keep everything else as it is\.$/), model: 'fake-edit.safetensors', count: 2, seed: -1, tool: 'light' })
  await settled(request)
  const strip = page.getByRole('button', { name: /^Variant \d$/ })
  await expect(strip).toHaveCount(2)
  await expect(strip.first()).toHaveAttribute('aria-pressed', 'true')
  await strip.nth(1).click()
  const { jobs } = await (await request.get('/nyxdiffusion/jobs')).json()
  const made = jobs.filter((job: { kind: string }) => job.kind === 'instruct').at(-1).pictures as string[]
  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  await expect(notice(page)).toContainText('Kept: the relit picture')
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  expect(tray.find((one: { id: string }) => one.id === id).final).toBe(made[1])
  // Its history: the light, then the model's finish from it.
  const { versions } = await (await request.get(`/nyxdiffusion/picture/versions?id=${id}`)).json()
  expect(versions.slice(-2).map((version: { tool: string }) => version.tool)).toEqual(['relight', 'instruct'])
  await expect(page.getByRole('button', { name: /^Variant \d$/ })).toHaveCount(0)
})

test('Relight: finished by IC-Light, which reads the picture before the light', async ({ page, request }) => {
  const id = await picked(page, 'a lamp')
  const side = panel(page)
  await side.getByRole('combobox', { name: 'Edit model' }).click()
  await expect(page.getByRole('option')).toHaveText(['fake-edit', 'IC-Light FBC iclight_sd15_fbc', 'IC-Light FC iclight_sd15_fc'])
  await page.getByRole('option', { name: 'iclight_sd15_fc' }).click()
  await side.getByRole('button', { name: 'Cool' }).click()
  const asked = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/instruct'))
  const answered = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/fix/instruct'))
  await side.getByRole('button', { name: 'Apply light · 1 variant' }).click()
  expect((await asked).postDataJSON()).toEqual({ id, words: expect.stringMatching(/^[a-z ,]*blue light coming from [a-z ,]+$/), model: 'iclight_sd15_fc.safetensors', count: 1, seed: -1, tool: 'light' })
  const job = (await (await answered).json()).job.id as string
  await settled(request)
  const { jobs } = await (await request.get('/nyxdiffusion/jobs')).json()
  const done = jobs.find((one: { id: string }) => one.id === job)
  expect([done.state, done.pictures.length]).toEqual(['done', 1])
  await expect(page.getByRole('button', { name: /^Variant \d$/ })).toHaveCount(1)
})

test('Relight: IC-Light lit by a background picked from the tray', async ({ page, request }) => {
  // The background: another picture in the tray, made first.
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a beach', count: 1, cards: [], refs: [] } } })).ok()).toBe(true)
  await settled(request)
  const beach = (await sheets(request))[0].pictures[0].id as string
  expect((await request.post('/nyxdiffusion/mark', { data: { id: beach, picked: true } })).ok()).toBe(true)
  const id = await picked(page, 'a lamp')
  const side = panel(page)
  await side.getByRole('button', { name: 'Cool' }).click()
  // The edit model and the other IC-Light ask for no background.
  await expect(side.getByRole('group', { name: 'Background' })).toHaveCount(0)
  await side.getByRole('combobox', { name: 'Edit model' }).click()
  await page.getByRole('option', { name: 'iclight_sd15_fbc' }).click()
  const backgrounds = side.getByRole('group', { name: 'Background' })
  const finish = side.getByRole('button', { name: /^Apply light/ })
  await expect(finish).toBeDisabled()
  const pictures = backgrounds.getByRole('button')
  const count = await pictures.count()
  expect(count).toBeGreaterThan(0)
  // Picked, taken off, picked again: one at a time.
  await pictures.last().click()
  await expect(pictures.last()).toHaveAttribute('aria-pressed', 'true')
  await pictures.last().click()
  await expect(finish).toBeDisabled()
  await pictures.last().click()
  if (count > 1) {
    await pictures.first().click()
    await expect(backgrounds.locator('[aria-pressed="true"]')).toHaveCount(1)
    await pictures.last().click()
  }
  const asked = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/fix/instruct'))
  const answered = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/fix/instruct'))
  await finish.click()
  const body = (await asked).postDataJSON()
  expect(body).toEqual({ id, words: expect.any(String), model: 'iclight_sd15_fbc.safetensors', count: 1, seed: -1, tool: 'light', references: [expect.any(String)] })
  const job = (await (await answered).json()).job.id as string
  await settled(request)
  const { jobs } = await (await request.get('/nyxdiffusion/jobs')).json()
  const done = jobs.find((one: { id: string }) => one.id === job)
  expect([done.state, done.pictures.length]).toEqual(['done', 1])
  expect(body.references[0]).toBe((await (await request.get('/nyxdiffusion/library')).json()).tray.filter((one: { id: string }) => one.id !== id).at(-1).id)
})

test('Relight: an error of the server is shown, and Start again', async ({ page }) => {
  await picked(page, 'a teapot')
  const side = panel(page)
  await page.route('**/nyxdiffusion/relight/preview', (route) =>
    route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Depth is unavailable: no depth reader is installed on this computer. Use a gradient instead.' }) }),
  )
  await side.getByRole('button', { name: 'Daylight' }).click()
  await expect(side.getByRole('alert')).toContainText('no depth reader is installed on this computer')
  await page.unroute('**/nyxdiffusion/relight/preview')
  await side.getByRole('button', { name: 'Start again' }).click()
  await expect(side.getByRole('button', { name: 'Start again' })).toBeDisabled()
  await expect(side.getByRole('button', { name: 'Warm' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('light-shown')).toHaveAttribute('src', /\/image\//)
})

test('[FIX-053] Apply light says that the lighting became a version, and Undo puts the picture back beside the variants', async ({ page, request }) => {
  const id = await picked(page, 'a lamp by the window')
  const side = panel(page)
  await side.getByRole('button', { name: 'Cool' }).click()
  await side.getByRole('button', { name: /^Apply light/ }).click()
  await expect(page.getByText('This lighting is kept as a new version: the model works from it.')).toBeVisible()
  await settled(request)
  const variants = page.getByRole('button', { name: /^Variant \d$/ })
  await expect(variants.first()).toBeVisible()
  const count = await variants.count()
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click()
  const versions = async () => (await (await request.get(`/nyxdiffusion/picture/versions?id=${id}`)).json()).versions as { id: string; tool: string; restored?: unknown }[]
  // The lighting stays among the versions, with a copy of the picture before it on top.
  await expect.poll(async () => (await versions()).length).toBe(3)
  await expect(variants).toHaveCount(count)
  // A variant can be kept still.
  await page.locator('header').getByRole('button', { name: 'Keep', exact: true }).click()
  await expect.poll(async () => (await versions()).at(-1)!.tool).toBe('instruct')
})
