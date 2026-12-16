import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, settled, sheets } from './helpers'

// Wan 2.1 first-last-frame (wan_flf2v) on the fake host: the station offers both pictures for
// it, not for Wan image to video, and sends both.
test.describe.configure({ mode: 'serial' })

test('a Wan film from one picture to another', async ({ page, request }) => {
  await makeSheet(request, 'two squares', 2)
  const ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const seeds = ids.map((id) => String(tray.find((one: { id: string }) => one.id === id).params.seed))

  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'The film to make' })
  const pick = async (name: string) => {
    await form.getByRole('combobox', { name: 'Model' }).click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  await pick('fake-wan-i2v.safetensors')
  await expect(form.getByRole('group', { name: 'End on' })).toHaveCount(0)
  await pick('fake-wan-flf2v.safetensors')
  await expect(form.getByRole('combobox', { name: 'Voice', exact: true })).toHaveCount(0)
  await form.getByLabel('What happens').fill('one square turns into the other')
  await form.getByRole('slider').nth(1).focus() // Films: one
  await page.keyboard.press('Home')
  await form.getByRole('group', { name: 'Start on' }).getByRole('button', { name: `Seed ${seeds[0]}`, exact: true }).click()
  await form.getByRole('group', { name: 'End on' }).getByRole('button', { name: `Seed ${seeds[1]}`, exact: true }).click()

  const asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video') && call.method() === 'POST')
  const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await form.getByRole('button', { name: 'Make 1 film' }).click()
  const body = (await asking).postDataJSON()
  expect([body.model, body.first, body.last]).toEqual(['fake-wan-flf2v.safetensors', ids[0], ids[1]])
  const { sheet } = await (await making).json()
  await settled(request)
  const { sheets: after } = await (await request.get('/nyxdiffusion/videos')).json()
  const made = after.find((one: { id: string }) => one.id === sheet).pictures[0]
  expect([made.params.family, made.params.first, made.params.last, made.params.fps]).toEqual(['wan_flf2v', ids[0], ids[1], 16])
})
