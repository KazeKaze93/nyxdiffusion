import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, settled, sheets } from './helpers'

// A picture moved as the people of a film move (Wan Animate, web.py answer_video with "motion")
// on the fake host, whose Animate model lays the picture half over the motion film's frames.
test.describe.configure({ mode: 'serial' })

test('a picture moved as a film moves', async ({ page, request }) => {
  await makeSheet(request, 'a red figure', 1)
  const picture = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture, picked: true } })).ok()).toBe(true)
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const seed = String(tray.find((one: { id: string }) => one.id === picture).params.seed)
  // Two films to take the motion from: a landscape one and a portrait one.
  const dance = await request.post('/nyxdiffusion/video', {
    data: { prompt: 'circles drift', model: 'fake-video.safetensors', count: 1, seed: 31, seconds: 1, width: 864, height: 480 },
  })
  const tall = await request.post('/nyxdiffusion/video', {
    data: { prompt: 'circles rise', model: 'fake-video.safetensors', count: 1, seed: 32, seconds: 1, width: 640, height: 640 },
  })
  expect(tall.ok()).toBe(true)
  const tallSheet = (await tall.json()).sheet
  expect(dance.ok()).toBe(true)
  const danceSheet = (await dance.json()).sheet
  await settled(request)
  const { sheets: before } = await (await request.get('/nyxdiffusion/videos')).json()
  const motion = before.find((one: { id: string }) => one.id === danceSheet).pictures[0]
  const square = before.find((one: { id: string }) => one.id === tallSheet).pictures[0]

  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'The film to make' })
  await expect(form.getByRole('group', { name: 'Motion from' })).toHaveCount(0)
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-animate.safetensors', exact: true }).click()
  await form.getByLabel('What happens').fill('a red figure dances')
  await form.getByRole('slider').nth(1).focus() // Films: one
  await page.keyboard.press('Home')
  const make = form.getByRole('button', { name: 'Make 1 film' })
  // Both the film and the picture are needed.
  await expect(make).toBeDisabled()
  await expect(form.getByRole('group', { name: 'Start on' })).toHaveCount(0)
  await form.getByRole('group', { name: 'The picture to move' }).getByRole('button', { name: `Seed ${seed}`, exact: true }).click()
  await expect(make).toBeDisabled()
  const films = form.getByRole('group', { name: 'Motion from' })
  const choice = films.locator('button[aria-pressed]').filter({ has: page.locator(`img[src*="${motion.id}"]`) })
  const size = form.getByRole('combobox', { name: 'Size' })
  await expect(size).toHaveText(/1344×768/) // the size kept from before
  // The size takes the shape of the film chosen, the nearest in area: its people are not cut off.
  await films.locator('button[aria-pressed]').filter({ has: page.locator(`img[src*="${square.id}"]`) }).click()
  await expect(size).toHaveText(/1024×1024/)
  await choice.click()
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
  await expect(size).toHaveText(/1344×768/)
  await expect(make).toBeEnabled()
  // Chosen again: none, and nothing can be made.
  await choice.click()
  await expect(make).toBeDisabled()
  await choice.click()
  // The film without the picture: nothing either.
  const pictures = form.getByRole('group', { name: 'The picture to move' })
  await pictures.getByRole('button', { name: 'None', exact: true }).click()
  await expect(make).toBeDisabled()
  await pictures.getByRole('button', { name: `Seed ${seed}`, exact: true }).click()
  await expect(make).toBeEnabled()

  const asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video') && call.method() === 'POST')
  const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await make.click()
  const body = (await asking).postDataJSON()
  expect([body.model, body.motion_from, body.first, body.width, body.height]).toEqual(['fake-wan-animate.safetensors', motion.id, picture, 1344, 768])
  const { sheet } = await (await making).json()
  await settled(request)
  const { sheets: after } = await (await request.get('/nyxdiffusion/videos')).json()
  const made = after.find((one: { id: string }) => one.id === sheet).pictures[0]
  expect([made.params.motion_from, made.params.first, made.params.fps]).toEqual([motion.id, picture, 24])
  await expect(page.locator(`[data-film="${made.id}"]`)).toHaveCount(1)
})
