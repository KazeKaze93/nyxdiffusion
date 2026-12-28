import { expect, test } from '@playwright/test'

import { frameSlot, goTo, makeSheet, open, putFrame, settled, sheets } from './helpers'

// Wan 2.1 first-last-frame (wan_flf2v) on the fake host: the station offers both pictures for
// it, not for Wan image to video, and sends both.
test.describe.configure({ mode: 'serial' })

test('a Wan film from one picture to another', async ({ page, request }) => {
  await makeSheet(request, 'two squares', 2)
  const ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)

  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  const pick = async (name: string) => {
    await form.getByRole('combobox', { name: 'Model' }).click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  await pick('fake-wan-i2v.safetensors')
  await expect(frameSlot(page, 'Last frame')).toHaveCount(0)
  await pick('fake-wan-flf2v.safetensors')
  await expect(form.getByRole('combobox', { name: 'Voice', exact: true })).toHaveCount(0)
  await form.getByLabel('Prompt', { exact: true }).fill('one square turns into the other')
  await putFrame(page, 'First frame', ids[0])
  await putFrame(page, 'Last frame', ids[1])

  const asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video') && call.method() === 'POST')
  const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await form.getByRole('button', { name: 'Generate 1 video' }).click()
  const body = (await asking).postDataJSON()
  expect([body.model, body.first, body.last]).toEqual(['fake-wan-flf2v.safetensors', ids[0], ids[1]])
  const { sheet } = await (await making).json()
  await settled(request)
  const { sheets: after } = await (await request.get('/nyxdiffusion/videos')).json()
  const made = after.find((one: { id: string }) => one.id === sheet).pictures[0]
  expect([made.params.family, made.params.first, made.params.last, made.params.fps]).toEqual(['wan_flf2v', ids[0], ids[1], 16])
})

test('[VIDEO-035] the two files of Wan 2.2 14B are one model, which starts or ends on a picture', async ({ page, request }) => {
  await makeSheet(request, 'a square alone', 1)
  const id = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  const name = 'fake-wan2.2_i2v_14B (high + low noise)'
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name, exact: true }).click()
  await form.getByLabel('Prompt', { exact: true }).fill('the square rolls away')
  const make = form.getByRole('button', { name: 'Generate 1 video' })
  await expect(make).toBeDisabled()
  await expect(form).toContainText('This model makes a video from a picture: choose a first or a last frame.')
  await putFrame(page, 'Last frame', id)
  await expect(make).toBeEnabled()
  await expect(form).not.toContainText('This model makes a video from a picture')

  const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await make.click()
  const { sheet } = await (await making).json()
  await settled(request)
  const { sheets: after } = await (await request.get('/nyxdiffusion/videos')).json()
  const { params } = after.find((one: { id: string }) => one.id === sheet).pictures[0]
  expect([params.model, params.last, params.steps, params.files.length]).toEqual([name, id, 4, 2])
})

test('[VIDEO-048] the buttons of a square frame leave its label readable', async ({ page, request }) => {
  await makeSheet(request, 'two squares side by side', 2)
  const ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  // The form as it was left: two frames, a square film.
  await page.setViewportSize({ width: 1000, height: 700 })
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-flf2v.safetensors', exact: true }).click()
  await form.getByRole('combobox', { name: 'Resolution' }).click()
  await page.getByRole('option', { name: /square/ }).first().click()
  await putFrame(page, 'First frame', ids[0])
  await putFrame(page, 'Last frame', ids[1])
  // With a film made the frames are small.
  await form.getByLabel('Prompt', { exact: true }).fill('one square follows the other')
  await form.getByRole('button', { name: 'Generate 1 video' }).click()
  await expect(page.getByText('No videos yet')).toHaveCount(0)
  await settled(request)
  const slots = page.locator('[data-frame-slot]')
  await expect(slots).toHaveCount(2)
  // The words of the page as they are in Russian, the longest of the three languages.
  for (const words of [['Last frame', 'Change'], ['Последний кадр', 'Изменить'], ['Ключевой кадр 12', 'Изменить']]) {
    for (const at of [0, 1]) {
      const shown = await slots.nth(at).evaluate((slot, [name, change]) => {
        const label = [...slot.querySelectorAll('span')].find((one) => one.textContent)!
        const buttons = [...slot.querySelectorAll('button')]
        label.textContent = name
        buttons[0].textContent = change
        const box = (one: Element) => one.getBoundingClientRect()
        const [frame, own] = [box(slot), box(label)]
        return buttons.map(box).map((one) => ({ apart: one.left >= own.right || one.top >= own.bottom, inside: one.right <= frame.right && one.left >= frame.left }))
      }, words)
      expect(shown, `${words[0]}, frame ${at + 1}`).toEqual([{ apart: true, inside: true }, { apart: true, inside: true }])
    }
  }
})
