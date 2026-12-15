import { expect, test } from '@playwright/test'

import { goTo, makeSheet, open, settled, sheets } from './helpers'

// A picture that speaks a voice (InfiniteTalk, web.py answer_video with "voice") on the fake
// host: a sound of the Audio station is the voice; the film is as long as it, with it as sound.
test.describe.configure({ mode: 'serial' })

test('a picture speaks a sound of the Audio station', async ({ page, request }) => {
  await makeSheet(request, 'a calm face', 1)
  const picture = (await sheets(request))[0].pictures[0].id
  expect((await request.post('/nyxdiffusion/mark', { data: { id: picture, picked: true } })).ok()).toBe(true)
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  const seed = String(tray.find((one: { id: string }) => one.id === picture).params.seed)
  const asked = await request.post('/nyxdiffusion/audio', {
    data: { prompt: 'a soft hum', model: 'fake-sounds.safetensors', count: 1, seed: 41, seconds: 2 },
  })
  expect(asked.ok()).toBe(true)
  // A film without sound is no voice.
  const quiet = await request.post('/nyxdiffusion/video', {
    data: { prompt: 'quiet circles', model: 'fake-video.safetensors', count: 1, seed: 42, seconds: 1 },
  })
  expect(quiet.ok()).toBe(true)
  await settled(request)
  const { sheets: found } = await (await request.get('/nyxdiffusion/sounds')).json()
  const voice = found.flatMap((sheet: { pictures: { id: string; params: { prompt: string } }[] }) => sheet.pictures)
    .find((one: { params: { prompt: string } }) => one.params.prompt === 'a soft hum')

  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = page.getByRole('complementary', { name: 'The film to make' })
  await expect(form.getByRole('combobox', { name: 'Voice' })).toHaveCount(0)
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-i2v.safetensors', exact: true }).click()
  await form.getByLabel('What happens').fill('she hums softly')
  await form.getByRole('slider').nth(1).focus() // Films: one
  await page.keyboard.press('Home')
  const make = form.getByRole('button', { name: 'Make 1 film' })
  const voices = form.getByRole('combobox', { name: 'Voice' })
  await expect(voices).toHaveText('None: the picture just moves')
  // No voice: the picture just moves, as long as asked; the length is set by hand.
  await expect(form.getByText('Length', { exact: true })).toHaveCount(1)
  await expect(form.getByRole('group', { name: 'Start on' })).toHaveCount(1)
  await voices.click()
  await page.getByRole('option', { name: /^a soft hum · seed 41$/ }).click()
  // With a voice: the length is the voice's, and the picture that speaks is needed.
  await expect(form.getByText('Length', { exact: true })).toHaveCount(0)
  await expect(form.getByText(/The picture speaks or sings the voice/)).toBeVisible()
  const pictures = form.getByRole('group', { name: 'The picture that speaks' })
  await pictures.getByRole('button', { name: 'None', exact: true }).click()
  await expect(make).toBeDisabled()
  await pictures.getByRole('button', { name: `Seed ${seed}`, exact: true }).click()
  await expect(make).toBeEnabled()

  const asking = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video') && call.method() === 'POST')
  const making = page.waitForResponse((answer) => answer.url().endsWith('/nyxdiffusion/video') && answer.request().method() === 'POST')
  await make.click()
  const body = (await asking).postDataJSON()
  expect([body.model, body.voice, body.first]).toEqual(['fake-wan-i2v.safetensors', voice.id, picture])
  const { sheet } = await (await making).json()
  await settled(request)
  const { sheets: after } = await (await request.get('/nyxdiffusion/videos')).json()
  const made = after.find((one: { id: string }) => one.id === sheet).pictures[0]
  expect([made.params.voice, made.params.fps, made.video.sound]).toEqual([voice.id, 25, true])
  expect(made.params.seconds).toBeLessThanOrEqual(2)

  // The film that speaks is a voice too: it is offered among them, and a joined film without
  // words of its own by what it is; back to none sends none.
  const joined = await request.post('/nyxdiffusion/video/edit', {
    data: { edit: { clips: [{ id: made.id, from: 0, to: 0.2, speed: 1, fade: 0 }], music: null, sound: true, titles: [], shape: 'film', fit: 'crop' } },
  })
  expect(joined.ok()).toBe(true)
  await page.reload()
  await goTo(page, 'Video')
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'fake-wan-i2v.safetensors', exact: true }).click()
  await form.getByLabel('What happens').fill('she hums softly')
  await form.getByRole('slider').nth(1).focus() // Films: one
  await page.keyboard.press('Home')
  await voices.click()
  await expect(page.getByRole('option', { name: /^Film: she hums softly/ })).toHaveCount(1)
  await expect(page.getByRole('option', { name: 'Edited film', exact: true })).toHaveCount(1)
  await expect(page.getByRole('option', { name: 'Film:', exact: true })).toHaveCount(0)
  await expect(page.getByRole('option', { name: /quiet circles/ })).toHaveCount(0)
  // A voice, then none again: none is sent.
  await page.getByRole('option', { name: /^a soft hum · seed 41$/ }).click()
  await voices.click()
  await page.getByRole('option', { name: 'None: the picture just moves' }).click()
  await expect(voices).toHaveText('None: the picture just moves')
  const plain = page.waitForRequest((call) => call.url().endsWith('/nyxdiffusion/video') && call.method() === 'POST')
  await make.click()
  expect((await plain).postDataJSON().voice).toBe('')
  await settled(request)
})
