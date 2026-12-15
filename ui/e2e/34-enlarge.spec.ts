import { expect, test } from '@playwright/test'

import { goTo, open, settled } from './helpers'

// A film enlarged by a video upscaler (web.py answer_video_upscale) on the fake host, whose
// upscaler resizes each frame: a new film beside the first on its sheet, marked with its scale.
test.describe.configure({ mode: 'serial' })

test('a film enlarged three times, beside the film on its sheet', async ({ page, request }) => {
  const { video } = await (await request.get('/nyxdiffusion/options')).json()
  expect(video.upscalers).toEqual(['fake-seedvr2.safetensors'])
  expect(video.enlarge).toEqual([1.5, 2, 3, 4])
  const made = await request.post('/nyxdiffusion/video', {
    data: { prompt: 'circles drift', model: 'fake-video.safetensors', count: 1, seed: 21, seconds: 1, width: 512, height: 384 },
  })
  expect(made.ok()).toBe(true)
  const { sheet } = await made.json()
  await settled(request)
  const films = async () => (await (await request.get('/nyxdiffusion/videos')).json()).sheets.find((one: { id: string }) => one.id === sheet).pictures
  const [film] = await films()

  await open(page)
  await goTo(page, 'Video')
  await page.locator(`[data-film="${film.id}"]`).click()
  const player = page.getByRole('dialog')
  const scale = player.getByRole('combobox', { name: 'How many times larger' })
  await expect(scale).toHaveText('×2')
  await scale.click()
  await expect(page.getByRole('option')).toHaveText(['×1.5', '×2', '×3', '×4'])
  await page.getByRole('option', { name: '×3', exact: true }).click()
  await expect(scale).toHaveText('×3')
  const asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video/upscale'))
  const answered = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video/upscale'))
  await player.getByRole('button', { name: 'Enlarge the film' }).click()
  expect((await asking).postDataJSON()).toEqual({ id: film.id, scale: 3 })
  expect((await answered).ok()).toBe(true)
  await expect(player).toHaveCount(0)
  await settled(request)

  const after = await films()
  expect(after).toHaveLength(2)
  const big = after.find((one: { id: string }) => one.id !== film.id)
  expect(big.params.enlarged).toEqual({ from: film.id, scale: 3, model: 'fake-seedvr2.safetensors' })
  expect([big.width, big.height]).toEqual([film.width * 3, film.height * 3])
  const tile = page.locator(`[data-film="${big.id}"]`)
  await expect(tile).toContainText('×3')
  await expect(page.locator(`[data-film="${film.id}"]`)).not.toContainText('×')
})

test('no upscaler, no enlarging', async ({ page }) => {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    await route.fulfill({ response: answer, json: { ...options, video: { ...options.video, upscalers: [] } } })
  })
  await open(page)
  await goTo(page, 'Video')
  await page.locator('[data-film]').first().click()
  const player = page.getByRole('dialog')
  await expect(player.getByRole('button', { name: 'Take this frame to Fix' })).toBeVisible()
  await expect(player.getByRole('button', { name: 'Enlarge the film' })).toHaveCount(0)
  await expect(player.getByRole('combobox', { name: 'How many times larger' })).toHaveCount(0)
})
