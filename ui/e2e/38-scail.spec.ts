import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, putFrame, settled, sheets } from './helpers'

// SCAIL-2 on the fake host: a picture's character put into a film.
test('[VIDEO-168] a character takes the place of somebody in a video, and the settings come back', async ({ page, request }) => {
  await makeSheet(request, 'a red robot', 1)
  const picture = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture, picked: true } })).ok()).toBe(true)
  const { sheet: dance } = await (await request.post('/nyxdiffusion/video', { data: { prompt: 'circles drift', model: 'fake-video.safetensors', count: 1, seed: 43, seconds: 1 } })).json()
  await settled(request)
  const films = async () => (await (await request.get('/nyxdiffusion/videos')).json()).sheets as { id: string; pictures: { id: string; params: Record<string, unknown> }[] }[]
  const source = (await films()).find((one) => one.id === dance)!.pictures[0].id

  await page.setViewportSize({ width: 1000, height: 700 })
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  const choose = async (name: string) => {
    await form.getByRole('combobox', { name: 'Model' }).click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  // Wan Animate only moves the picture: no choice there.
  await choose('fake-wan-animate.safetensors')
  await expect(form.getByRole('group', { name: 'Motion from' })).toBeVisible()
  await expect(form.getByRole('radiogroup', { name: 'What to make' })).toHaveCount(0)
  await choose('fake-scail.safetensors')
  await form.getByLabel('Prompt', { exact: true }).fill('a robot dances')
  await putFrame(page, 'The picture to move', picture)
  await form.getByRole('group', { name: 'Motion from' }).locator('button[aria-pressed]').filter({ has: page.locator(`img[src*="${source}"]`) }).click()
  const ways = form.getByRole('radiogroup', { name: 'What to make' })
  await expect(ways.getByRole('radio', { name: 'Move the picture' })).toBeChecked()
  await ways.getByRole('radio', { name: 'Replace the person' }).click()
  await form.getByLabel('Who in the video').fill('man on the left')
  const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await form.getByRole('button', { name: 'Generate 1 video' }).click()
  const answer = await making
  expect(answer.request().postDataJSON()).toMatchObject({ motion_from: source, first: picture, replace: true, who: 'man on the left' })
  const { sheet } = await answer.json()
  await settled(request)
  const made = (await films()).find((one) => one.id === sheet)!.pictures[0]
  expect(made.params).toMatchObject({ family: 'scail2', replace: true, who: 'man on the left' })

  await ways.getByRole('radio', { name: 'Move the picture' }).click()
  await form.getByLabel('Who in the video').fill('')
  await page.locator(`[data-film="${made.id}"]`).first().click()
  await page.getByRole('button', { name: 'Use its prompt and settings' }).click()
  await expect(ways.getByRole('radio', { name: 'Replace the person' })).toBeChecked()
  await expect(form.getByLabel('Who in the video')).toHaveValue('man on the left')
})

test('[VIDEO-169] the station starts with a model that needs words alone, whatever comes first by name', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  const { video } = await (await request.get('/nyxdiffusion/options')).json()
  expect(video.models[0].name).toBe('fake-scail.safetensors')
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  await expect(form.getByRole('combobox', { name: 'Model' })).toContainText('fake-video')
  await form.getByLabel('Prompt', { exact: true }).fill('circles drift')
  await expect(form.getByRole('button', { name: /^Generate \d+ videos?$/ })).toBeEnabled()
})
