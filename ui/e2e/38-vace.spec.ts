import { expect, test } from '@playwright/test'

import { frameSlot, goTo, makeSheet, open, putFrame, settled, sheets } from './helpers'

// Wan VACE on the fake host: a film that follows another one, with a picture of who is in it.
test.describe.configure({ mode: 'serial' })

test('[VIDEO-159] a film follows another, and its settings come back into the form', async ({ page, request }) => {
  await makeSheet(request, 'a red robot', 1)
  const picture = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture, picked: true } })).ok()).toBe(true)
  const { sheet: dance } = await (await request.post('/nyxdiffusion/video', {
    data: { prompt: 'circles drift', model: 'fake-video.safetensors', count: 1, seed: 41, seconds: 1, width: 640, height: 640 },
  })).json()
  await settled(request)
  const films = async () => (await (await request.get('/nyxdiffusion/videos')).json()).sheets as { id: string; pictures: { id: string; params: Record<string, unknown> }[] }[]
  const source = (await films()).find((one) => one.id === dance)!.pictures[0].id

  await page.setViewportSize({ width: 1000, height: 700 })
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  const choose = async (label: string, name: string) => {
    await form.getByRole('combobox', { name: label }).click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  await expect(form.getByRole('group', { name: 'Video to follow' })).toHaveCount(0)
  await choose('Model', 'fake-wan-vace.safetensors')
  await form.getByLabel('Prompt', { exact: true }).fill('a robot dances')
  // Neither a film nor a picture is needed: it makes films from words too.
  const make = form.getByRole('button', { name: 'Generate 1 video' })
  await expect(make).toBeEnabled()
  await expect(form.getByRole('combobox', { name: 'What to follow' })).toHaveCount(0)
  await putFrame(page, 'Reference', picture)
  const choice = form.getByRole('group', { name: 'Video to follow' }).locator('button[aria-pressed]').filter({ has: page.locator(`img[src*="${source}"]`) })
  await choice.click()
  await expect(form.getByRole('combobox', { name: 'Resolution' })).toHaveText(/square/)
  await expect(form.getByRole('combobox', { name: 'What to follow' })).toHaveText('Pose')
  await choose('What to follow', 'Depth')
  // The three frames of the smallest window lie inside it.
  for (const name of ['First frame', 'Last frame', 'Reference']) {
    const box = (await frameSlot(page, name).boundingBox())!
    expect(box.x + box.width, name).toBeLessThanOrEqual(1000)
  }
  const asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video') && call.method() === 'POST')
  const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await make.click()
  expect((await asking).postDataJSON()).toMatchObject({ motion_from: source, follow: 'depth', reference: picture })
  const { sheet } = await (await making).json()
  await settled(request)
  const made = (await films()).find((one) => one.id === sheet)!.pictures[0]
  expect(made.params).toMatchObject({ family: 'wan_vace', follow: 'depth', motion_from: source, reference: picture, fps: 16 })

  // Another model sends nothing of it; the film's settings bring all of it back.
  await choose('Model', 'fake-wan-t2v.safetensors')
  await expect(form.getByRole('group', { name: 'Video to follow' })).toHaveCount(0)
  await page.locator(`[data-film="${made.id}"]`).first().click()
  await expect(page.getByText('Follows', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Use its prompt and settings' }).click()
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
  await expect(form.getByRole('combobox', { name: 'What to follow' })).toHaveText('Depth')
  await expect(frameSlot(page, 'Reference').locator('img')).toHaveAttribute('src', new RegExp(picture))
})

test('[VIDEO-160] a way whose files are not here is not offered, and the form says what it needs', async ({ page, request }) => {
  const { sheet } = await (await request.post('/nyxdiffusion/video', { data: { prompt: 'circles', model: 'fake-video.safetensors', count: 1, seconds: 1 } })).json()
  await settled(request)
  const source = (await (await request.get('/nyxdiffusion/videos')).json()).sheets.find((one: { id: string }) => one.id === sheet).pictures[0].id
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await (await route.fetch()).json()
    answer.video.families.wan_vace.follow = ['lines', 'film']
    await route.fulfill({ json: answer })
  })
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-vace.safetensors', exact: true }).click()
  await form.getByRole('group', { name: 'Video to follow' }).locator('button[aria-pressed]').filter({ has: page.locator(`img[src*="${source}"]`) }).click()
  const way = form.getByRole('combobox', { name: 'What to follow' })
  await expect(way).toHaveText('Outlines')
  await expect(form).toContainText('Pose and depth need the files of their ControlNet preprocessors.')
  await way.click()
  await expect(page.getByRole('option')).toHaveText(['Outlines', 'The video as it is'])
})

test('[VIDEO-172] the Video station offers the loader its GGUF models wait for, and installs nothing by itself', async ({ page }) => {
  let asked = 0
  let gguf: Record<string, unknown> = { can: true, installed: false, download: '1 MB', waiting: ['klein-Q8_0.gguf'], waiting_video: ['wan2.1_vace_14B-Q6_K.gguf'] }
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await (await route.fetch()).json()
    await route.fulfill({ json: { ...answer, gguf } })
  })
  await page.route('**/nyxdiffusion/gguf/install', (route) => {
    asked++
    return route.fulfill({ json: {} })
  })
  await page.setViewportSize({ width: 1000, height: 700 })
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'Video to make' })
  await expect(form.getByText('wan2.1_vace_14B-Q6_K.gguf can be used once the GGUF loader is installed.')).toBeVisible()
  await expect(form.getByText('klein-Q8_0.gguf')).toHaveCount(0)
  expect(asked).toBe(0)
  await form.getByRole('button', { name: 'Install it (1 MB)' }).click()
  await expect.poll(() => asked).toBe(1)

  gguf = { can: true, installed: true, download: '1 MB' }
  await page.reload()
  await expect(form.getByRole('combobox', { name: 'Model' })).toBeVisible()
  await expect(form.getByText(/GGUF loader is installed/)).toHaveCount(0)
})
