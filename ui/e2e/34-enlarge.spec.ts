import { expect, test } from '@playwright/test'

import { goTo, open, settled } from './helpers'

// A film enlarged by a video upscaler (web.py answer_video_upscale) on the fake host, whose
// upscaler resizes each frame: a new film beside the first on its sheet, marked with its scale.
test.describe.configure({ mode: 'serial' })

// A page still asking when its test ends must not fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

/** A film of this file's own, chosen in the player. */
async function ownFilm(page: import('@playwright/test').Page, request: import('@playwright/test').APIRequestContext) {
  const made = await request.post('/nyxdiffusion/video', {
    data: { prompt: 'a film of its own', model: 'fake-video.safetensors', count: 1, seed: 23, seconds: 1, width: 512, height: 384 },
  })
  const { sheet } = await made.json()
  await settled(request)
  const found = (await (await request.get('/nyxdiffusion/videos')).json()).sheets.find((one: { id: string }) => one.id === sheet).pictures[0]
  await open(page)
  await goTo(page, 'Video')
  await page.locator(`[data-film="${found.id}"]`).click()
  return found as { id: string }
}

test('a film enlarged three times, beside the film on its sheet', async ({ page, request }) => {
  const { video } = await (await request.get('/nyxdiffusion/options')).json()
  expect(video.upscalers).toEqual(['fake-seedvr2.safetensors', 'fake-relayvsr-x4.safetensors'])
  expect(video.enlarge_own).toEqual({ 'fake-relayvsr-x4.safetensors': [4] })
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
  const player = page.getByRole('complementary', { name: 'Chosen video' })
  const scale = player.getByRole('combobox', { name: 'How many times larger' })
  await expect(scale).toHaveText('×2')
  await scale.click()
  await expect(page.getByRole('option')).toHaveText(['×1.5', '×2', '×3', '×4'])
  await page.getByRole('option', { name: '×3', exact: true }).click()
  await expect(scale).toHaveText('×3')
  const asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video/upscale'))
  const answered = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video/upscale'))
  await player.getByRole('button', { name: 'Enlarge video' }).click()
  expect((await asking).postDataJSON()).toEqual({ id: film.id, scale: 3, model: 'fake-seedvr2.safetensors' })
  expect((await answered).ok()).toBe(true)
  await expect(player).toBeVisible() // the panel stays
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

test('[VIDEO-143] of two models that enlarge, the one chosen is used at its own scale and kept for the next film', async ({ page, request }) => {
  const film = await ownFilm(page, request)
  const player = page.getByRole('complementary', { name: 'Chosen video' })
  const model = player.getByRole('combobox', { name: 'Model that enlarges the video' })
  const scale = player.getByRole('combobox', { name: 'How many times larger' })
  await expect(model).toHaveText('fake-seedvr2')
  await scale.click()
  await page.getByRole('option', { name: '×3', exact: true }).click()
  await model.click()
  await page.getByRole('option', { name: 'fake-relayvsr-x4' }).click()
  // One scale is nothing to choose from: it is said, not offered.
  await expect(scale).toHaveCount(0)
  await expect(player.getByText('×4', { exact: true })).toBeVisible()
  const asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video/upscale'))
  await player.getByRole('button', { name: 'Enlarge video' }).click()
  expect((await asking).postDataJSON()).toEqual({ id: film.id, scale: 4, model: 'fake-relayvsr-x4.safetensors' })
  await settled(request)
  await page.reload()
  await goTo(page, 'Video')
  await page.locator('[data-film]').first().click()
  await expect(model).toHaveText('fake-relayvsr-x4')
  await model.click()
  await page.getByRole('option', { name: 'fake-seedvr2' }).click()
  await expect(scale).toHaveText('×3')
})

test('no upscaler, no enlarging', async ({ page, request }) => {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    await route.fulfill({ response: answer, json: { ...options, video: { ...options.video, upscalers: [] } } })
  })
  await ownFilm(page, request)
  const player = page.getByRole('complementary', { name: 'Chosen video' })
  await expect(player.getByRole('button', { name: 'Send this frame to Fix' })).toBeVisible()
  await expect(player.getByRole('button', { name: 'Enlarge video' })).toHaveCount(0)
  await expect(player.getByRole('combobox', { name: 'How many times larger' })).toHaveCount(0)
})

// Frames put between frames (web.py answer_video_smooth) on the fake host, which blends each two:
// smoother and as long, or slowed at the film's own rate.
test('a film made smoother, then slowed, each beside the film on its sheet', async ({ page, request }) => {
  const { video } = await (await request.get('/nyxdiffusion/options')).json()
  expect(video.smoothers).toEqual(['fake-rife.safetensors'])
  expect(video.smooth).toEqual([2, 3, 4])
  const made = await request.post('/nyxdiffusion/video', {
    data: { prompt: 'circles drift slowly', model: 'fake-video.safetensors', count: 1, seed: 22, seconds: 1, width: 512, height: 384 },
  })
  const { sheet } = await made.json()
  await settled(request)
  const films = async () => (await (await request.get('/nyxdiffusion/videos')).json()).sheets.find((one: { id: string }) => one.id === sheet).pictures
  const [film] = await films()

  await open(page)
  await goTo(page, 'Video')
  await page.locator(`[data-film="${film.id}"]`).click()
  let player = page.getByRole('complementary', { name: 'Chosen video' })
  const times = player.getByRole('combobox', { name: 'How many times as many frames' })
  await expect(times).toHaveText('×2')
  await times.click()
  await expect(page.getByRole('option')).toHaveText(['×2', '×3', '×4'])
  await page.getByRole('option', { name: '×3', exact: true }).click()
  let asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video/smooth'))
  let answered = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video/smooth'))
  await player.getByRole('button', { name: 'Make it smoother' }).click()
  expect((await asking).postDataJSON()).toEqual({ id: film.id, times: 3, slow: false })
  expect((await answered).ok()).toBe(true)
  await expect(player).toBeVisible() // the panel stays
  await settled(request)
  let after = await films()
  expect(after).toHaveLength(2)
  const smooth = after.find((one: { id: string }) => one.id !== film.id)
  expect(smooth.params.smoothed).toEqual({ from: film.id, times: 3, slow: false, model: 'fake-rife.safetensors' })
  expect(smooth.video.fps).toBe(film.video.fps * 3)
  await expect(page.locator(`[data-film="${smooth.id}"]`)).toContainText('smoother ×3')

  await page.locator(`[data-film="${film.id}"]`).click()
  player = page.getByRole('complementary', { name: 'Chosen video' })
  asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video/smooth'))
  answered = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video/smooth'))
  await player.getByRole('button', { name: 'Slow motion' }).click()
  expect((await asking).postDataJSON()).toEqual({ id: film.id, times: 3, slow: true }) // as it was left
  expect((await answered).ok()).toBe(true)
  await settled(request)
  after = await films()
  const slow = after.find((one: { id: string; params: { smoothed?: { slow: boolean } } }) => one.params.smoothed?.slow)
  expect(slow.video.fps).toBe(film.video.fps)
  // The fake film says 39 frames but has 6: slowed, it plays longer than made smoother.
  expect(slow.video.seconds).toBeGreaterThan(smooth.video.seconds * 1.5)
  await expect(page.locator(`[data-film="${slow.id}"]`)).toContainText('slowed ×3')
})

test('no model to put frames between frames, no such buttons', async ({ page, request }) => {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = await answer.json()
    await route.fulfill({ response: answer, json: { ...options, video: { ...options.video, smoothers: [] } } })
  })
  await ownFilm(page, request)
  const player = page.getByRole('complementary', { name: 'Chosen video' })
  await expect(player.getByRole('button', { name: 'Send this frame to Fix' })).toBeVisible()
  await expect(player.getByRole('button', { name: 'Make it smoother' })).toHaveCount(0)
  await expect(player.getByRole('button', { name: 'Slow motion' })).toHaveCount(0)
  await expect(player.getByRole('combobox', { name: 'How many times as many frames' })).toHaveCount(0)
})
