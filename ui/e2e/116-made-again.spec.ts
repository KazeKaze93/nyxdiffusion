import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import { frameSlot, goTo, makeSheet, notice, open, settled, sheets, station } from './helpers'

// How a video, a song or a spoken text was made is read on its station, copied and taken again;
// the stations of sound and 3D stand in the rail without a model too.
test.describe.configure({ mode: 'serial' })

const panel = (page: Page) => page.getByRole('complementary', { name: 'Chosen video' })
const videoForm = (page: Page) => page.getByRole('complementary', { name: 'Video to make' })
/** One main button, the folder once, and the Catalog beside them. */
async function oneWay(form: Locator) {
  await expect(form.getByRole('button', { name: /^Download and install/ }).first()).toHaveClass(/(^| )bg-primary/)
  await expect(form.locator('button.bg-primary')).toHaveCount(1)
  await expect(form.getByRole('button', { name: 'Open folder' })).toHaveCount(1)
}
const soundForm = (page: Page) => page.getByRole('complementary', { name: 'The sound to make' })

async function without(page: Page, ...parts: string[]) {
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const options = (await answer.json()) as Record<string, { models: unknown[] }>
    for (const part of parts) options[part] = { ...options[part], models: [] }
    await route.fulfill({ response: answer, json: options })
  })
}

async function clipboard(page: Page) {
  await page.addInitScript(() => {
    const kept = globalThis as unknown as { __copied: string }
    kept.__copied = ''
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: (text: string) => { kept.__copied = text; return Promise.resolve() } } })
  })
  return () => page.evaluate(() => (globalThis as unknown as { __copied: string }).__copied)
}

/** The text of the PNG a video or a sound is known by. */
async function pngText(request: APIRequestContext, id: string) {
  const bytes = await (await request.get(`/nyxdiffusion/image/${id}/full`)).body()
  let at = 8
  while (at < bytes.length) {
    const size = bytes.readUInt32BE(at)
    const kind = bytes.toString('latin1', at + 4, at + 8)
    const part = bytes.subarray(at + 8, at + 8 + size)
    if (kind === 'tEXt' && part.toString('latin1').startsWith('parameters\0')) return part.subarray(11).toString('latin1')
    if (kind === 'iTXt' && part.toString('latin1').startsWith('parameters\0')) return part.subarray(part.indexOf('\0\0\0\0', 10) + 5).toString('utf8').replace(/^\0+/, '')
    at += size + 12
  }
  return ''
}

/** A whole number of seconds is written 5.0 by Python and 5 by the page. */
const same = (text: string) => text.replace(/(\d)\.0(?=[,\n]|$)/g, '$1')

test('[AUDIO-024] [UI-117] Audio stands in the rail, the search and Settings without a model, with one main way to one; Video and 3D too', async ({ page }) => {
  await without(page, 'video', 'audio', 'mesh')
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await expect(station(page, 'Audio')).toBeVisible()
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox').fill('Audio')
  await expect(page.getByRole('option', { name: /^Audio/ }).first()).toBeVisible()
  await page.keyboard.press('Escape')
  await goTo(page, 'Audio')
  const form = soundForm(page)
  await form.getByRole('radio', { name: 'Sounds and music' }).click()
  await expect(form.getByRole('button', { name: 'Find it in Catalog' })).toBeVisible()
  await expect(form.getByText('Sounds and music by words')).toBeVisible()
  await oneWay(form)
  await expect(page.getByRole('button', { name: 'Add a sound file' })).toBeEnabled()
  await form.getByRole('radio', { name: 'Speech' }).click()
  await expect(form.getByText('Say a text aloud', { exact: true })).toBeVisible()
  await oneWay(form)
  await goTo(page, 'Video')
  await expect(videoForm(page).getByRole('button', { name: /^Download and install/ })).toHaveCount(3)
  await oneWay(videoForm(page))
  await goTo(page, '3D')
  await oneWay(page.getByRole('complementary', { name: 'The 3D model to make' }))
})

test('[MESH-006] 3D without a model: the set to install, and the 3D models made before stay', async ({ page, request }) => {
  await makeSheet(request, 'a cup', 1)
  const [picture] = (await sheets(request))[0].pictures
  const { mesh } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/mesh', { data: { model: mesh.models[0].name, image: picture.id, count: 1, seed: 77 } })).ok()).toBe(true)
  await settled(request)
  await without(page, 'audio', 'mesh')
  await open(page)
  await goTo(page, '3D')
  const form = page.getByRole('complementary', { name: 'The 3D model to make' })
  await expect(form.getByText('3D model from a picture')).toBeVisible()
  await expect(form.getByText(/does not cover the EU, the UK and South Korea/)).toBeVisible()
  await expect(form.getByRole('button', { name: 'Open folder' }).first()).toBeVisible()
  await expect(form.getByRole('button', { name: /^Generate/ })).toHaveCount(0)
  await expect(page.locator('[data-shape]').first()).toBeVisible()
  await expect(page.getByRole('link', { name: 'Save the file' })).toBeVisible()
})

test('[AUDIO-025] a sound goes under a video without an audio model', async ({ page, request }) => {
  const { audio } = await (await request.get('/nyxdiffusion/options')).json()
  const plain = audio.models.find((one: { family: string }) => one.family === 'stable_audio') ?? audio.models[0]
  await request.post('/nyxdiffusion/audio', { data: { model: plain.name, prompt: 'waves on stones', seconds: 2, count: 1, seed: 5 } })
  // By name: the first of the list may be one that wants a picture or another film as well.
  expect((await request.post('/nyxdiffusion/video', { data: { model: 'fake-video.safetensors', prompt: 'a bay', seconds: 1, count: 1, seed: 6 } })).ok()).toBe(true)
  await settled(request)
  await without(page, 'audio')
  await open(page)
  await goTo(page, 'Video')
  await page.locator('[data-film]').first().click()
  await expect(panel(page).getByRole('button', { name: 'Use this sound' })).toBeEnabled()
  await expect(panel(page).getByRole('combobox', { name: 'Video sound' })).toContainText('waves on stones')
})

test('[VIDEO-070] a video shows its model, steps, frames and words, and its data is copied as its file has it', async ({ page, request }) => {
  const copied = await clipboard(page)
  await open(page)
  await goTo(page, 'Video')
  await page.locator('[data-film]').first().click()
  const film = (await (await request.get('/nyxdiffusion/videos')).json()).sheets[0].pictures[0]
  const facts = panel(page).locator('dl')
  await expect(facts).toContainText(film.params.model)
  await expect(facts).toContainText(`Steps${film.params.steps}`)
  await expect(facts).toContainText(`Frames${film.video.frames} at ${film.video.fps} FPS`)
  await expect(panel(page)).toContainText('a bay')
  await panel(page).getByRole('button', { name: 'Copy all metadata' }).click()
  await expect(notice(page)).toHaveText(/All metadata copied/)
  expect(same(await copied())).toBe(same(await pngText(request, film.id)))
})

test('[VIDEO-071] the words and settings of a video are taken, undone, and what is gone is named', async ({ page, request }) => {
  const { video } = await (await request.get('/nyxdiffusion/options')).json()
  const able = video.models.find((one: { family: string }) => video.families[one.family].firstFrame && video.families[one.family].lastFrame)
  await makeSheet(request, 'two shores', 2)
  const [first, last] = (await sheets(request))[0].pictures
  const asked = { model: able.name, prompt: 'from shore to shore, '.repeat(12), seconds: 2, count: 1, seed: 4321, first: first.id, last: last.id, first_crop: [0.2, 0.5] }
  expect((await request.post('/nyxdiffusion/video', { data: asked })).ok()).toBe(true)
  await settled(request)
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const form = videoForm(page)
  const words = form.getByLabel('Prompt', { exact: true })
  await words.fill('what I was writing')
  await page.locator('[data-film]').first().click()
  // A long text is folded, and opened by its button.
  await panel(page).getByRole('button', { name: 'Show all' }).click()
  await expect(panel(page).getByRole('button', { name: 'Show less' })).toBeVisible()
  await panel(page).getByRole('button', { name: 'Use its prompt and settings' }).click()
  await expect(notice(page)).toContainText('Prompt and settings taken.')
  await expect(words).toHaveValue(asked.prompt)
  await expect(form.getByRole('combobox', { name: 'Model' })).toContainText(able.name)
  await expect(form.getByLabel('Seed', { exact: true })).toHaveValue('4321')
  await expect(form.getByRole('slider', { name: 'Duration' })).toHaveAttribute('aria-valuenow', '2')
  await expect(frameSlot(page, 'First frame').locator('img')).toHaveAttribute('src', new RegExp(first.id))
  await expect(frameSlot(page, 'Last frame').locator('img')).toHaveAttribute('src', new RegExp(last.id))
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(words).toHaveValue('what I was writing')
  await expect(frameSlot(page, 'First frame').locator('img')).toHaveCount(0)

  // Its last picture and its model are gone: both are named, the model chosen stays.
  await page.route(`**/image/${last.id}/thumb*`, (route) => route.fulfill({ status: 404, body: '' }))
  await page.route('**/nyxdiffusion/videos', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    json.sheets[0].pictures[0].params.model = 'gone_model.safetensors'
    await route.fulfill({ response: answer, json })
  })
  await page.reload()
  await goTo(page, 'Video')
  await page.locator('[data-film]').first().click()
  await panel(page).getByRole('button', { name: 'Use its prompt and settings' }).click()
  await expect(notice(page)).toContainText('No longer here: gone_model.safetensors, Last frame.')
  await expect(frameSlot(page, 'Last frame').locator('img')).toHaveCount(0)
  await expect(form.getByRole('combobox', { name: 'Model' })).not.toContainText('gone_model')
})

// No page.route in these two: with one the browser keeps nothing, and it is what it keeps that is tried.
test('[VIDEO-083] a picture deleted after it was shown is named as gone, though the browser still has it', async ({ page, request }) => {
  const { video } = await (await request.get('/nyxdiffusion/options')).json()
  const able = video.models.find((one: { family: string }) => video.families[one.family].firstFrame && video.families[one.family].lastFrame)
  await makeSheet(request, 'two bridges', 2)
  const [first, last] = (await sheets(request))[0].pictures
  expect((await request.post('/nyxdiffusion/video', { data: { model: able.name, prompt: 'from bridge to bridge', seconds: 2, count: 1, seed: 77, first: first.id, last: last.id } })).ok()).toBe(true)
  await settled(request)
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  const use = async () => {
    await page.locator('[data-film]').first().click()
    await panel(page).getByRole('button', { name: 'Use its prompt and settings' }).click()
  }
  await use()
  const shown = frameSlot(page, 'Last frame').locator('img')
  await expect(shown).toHaveAttribute('src', new RegExp(last.id))
  await expect.poll(() => shown.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth)).toBeGreaterThan(0)

  expect((await request.post('/nyxdiffusion/library/delete', { data: { ids: [last.id], sure: true, forever: true } })).ok()).toBe(true)
  await page.reload()
  await goTo(page, 'Video')
  await use()
  await expect(notice(page)).toContainText('No longer here: Last frame.')
  await expect(shown).toHaveCount(0)
  await expect(frameSlot(page, 'First frame').locator('img')).toHaveAttribute('src', new RegExp(first.id))
})

test('[VIDEO-084] a video deleted after it was shown leaves the timeline of the editor', async ({ page, request }) => {
  for (const prompt of ['the one that stays', 'the one that goes']) {
    expect((await request.post('/nyxdiffusion/video', { data: { model: 'fake-video.safetensors', prompt, seconds: 2, count: 1, seed: 5 } })).ok()).toBe(true)
    await settled(request)
  }
  const made = (await (await request.get('/nyxdiffusion/videos')).json()).sheets as { pictures: { id: string; params: { prompt: string } }[] }[]
  const [goes, stays] = made.map((sheet) => sheet.pictures[0])
  expect([goes.params.prompt, stays.params.prompt]).toEqual(['the one that goes', 'the one that stays'])
  await open(page)
  await page.evaluate(async ([one, other]) => {
    localStorage.setItem('nyxdiffusion.video.edit', JSON.stringify({ clips: [one, other].map((id) => ({ id, from: 0, to: 2, speed: 1, fade: 0 })) }))
    await (await fetch(`/nyxdiffusion/image/${one}/thumb`)).blob()
  }, [goes.id, stays.id])
  expect((await request.post('/nyxdiffusion/library/delete', { data: { ids: [goes.id], sure: true, forever: true } })).ok()).toBe(true)
  await page.reload()
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  await expect(editor.locator('[data-clip]')).toHaveCount(1)
  await page.evaluate(() => localStorage.removeItem('nyxdiffusion.video.edit'))
})

test('[VIDEO-072] a LoRA tag in the prompt of a video is a chip, and other words are none', async ({ page }) => {
  await open(page)
  await goTo(page, 'Video')
  const words = videoForm(page).getByLabel('Prompt', { exact: true })
  await words.fill('a boat <lora:ink_style:0.8>')
  const chips = videoForm(page).getByRole('region', { name: 'LoRAs' }).locator('li')
  await expect(chips).toHaveText(/ink_style/)
  await words.fill('a boat, lora: ink')
  await expect(chips).toHaveCount(0)
})

test('[AUDIO-026] a song: its words, tempo, key and model are read, copied and taken again', async ({ page, request }) => {
  const { audio } = await (await request.get('/nyxdiffusion/options')).json()
  const song = audio.models.find((one: { family: string }) => audio.families[one.family].tune)
  const lyrics = '[verse]\nMorning light\nacross the river\n\n[chorus]\nLet the day go'
  await request.post('/nyxdiffusion/audio', { data: { model: song.name, prompt: 'warm folk', lyrics, seconds: 30, bpm: 96, key: 'E minor', language: 'en', meter: '3', count: 1, seed: 909 } })
  await settled(request)
  const copied = await clipboard(page)
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.audio.form'))
  await open(page)
  await goTo(page, 'Audio')
  const batch = page.getByRole('region', { name: 'Batch of sounds' }).first()
  await batch.getByRole('button', { name: 'How it was made' }).click()
  for (const [name, value] of [['Model', song.name], ['Beats per minute', '96'], ['Key', 'E minor'], ['Beats per bar', '3'], ['Duration', '30 s']]) {
    await expect(batch.locator('dl > div').filter({ hasText: name })).toContainText(value)
  }
  await batch.getByRole('button', { name: 'Show all' }).click()
  await expect(batch.getByText('Let the day go')).toBeVisible()
  await batch.getByRole('button', { name: 'Copy all metadata' }).click()
  const made = (await (await request.get('/nyxdiffusion/sounds')).json()).sheets
  await expect.poll(async () => same(await copied())).toBe(same(await pngText(request, made[0].pictures[0].id)))

  const form = soundForm(page)
  await form.getByRole('radio', { name: 'Speech' }).click()
  await batch.getByRole('button', { name: 'Use its prompt and settings' }).click()
  await expect(form.getByRole('radio', { name: 'Sounds and music' })).toBeChecked()
  await expect(form.getByLabel('Words of the song')).toHaveValue(lyrics)
  await expect(form.getByRole('combobox', { name: 'Key' })).toContainText('E minor')
  await expect(form.getByRole('slider', { name: 'Beats per minute' })).toHaveAttribute('aria-valuenow', '96')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(form.getByRole('radio', { name: 'Speech' })).toBeChecked()
})

test('[AUDIO-027] without a model of its kind the settings of a sound can be copied, and why not taken is said', async ({ page }) => {
  await without(page, 'audio')
  await open(page)
  await goTo(page, 'Audio')
  const batch = page.getByRole('region', { name: 'Batch of sounds' }).first()
  await batch.getByRole('button', { name: 'How it was made' }).click()
  await expect(batch.getByRole('button', { name: 'Use its prompt and settings' })).toBeDisabled()
  await expect(batch.getByText('There is no audio model here to use them with.')).toBeVisible()
  await expect(batch.getByRole('button', { name: 'Copy all metadata' })).toBeEnabled()
})

test('[VIDEO-073] the card of a clip shows the frame at the end that is moved', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.edit'))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  await editor.locator('[data-add]').first().click()
  const clip = editor.locator('[data-clip="0"]')
  const frame = clip.locator('video')
  const at = () => frame.evaluate((video) => (video as unknown as { currentTime: number }).currentTime)
  await expect(clip.locator('[data-shown]')).toHaveCount(0)
  await clip.getByRole('slider', { name: 'Start' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(clip.locator('[data-shown]')).toHaveText(/^Start · 0\.1 s$/)
  await expect.poll(at).toBeCloseTo(0.1, 1)
  const end = clip.getByRole('slider', { name: 'End' })
  await end.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(clip.locator('[data-shown]')).toHaveText(/^End/)
  await expect.poll(at).toBeGreaterThan(0.1)
})

test('[LIB-053] Hires fix and Enlarge only are told in the file as A1111 tells them, and read back as they were set', async ({ request }) => {
  const { upscalers, finish } = await (await request.get('/nyxdiffusion/options')).json()
  const upscaler = (upscalers as string[]).at(-1)!
  const short = upscaler.replace(/\.(safetensors|pth|pt|bin)$/, '')
  const made = async (how: Record<string, unknown>) => {
    await makeSheet(request, 'a harbour in the rain', 1, { width: 832, height: 1216 })
    const picture = (await sheets(request))[0].pictures[0] as unknown as { id: string; params: { steps: number } }
    const asked = { scale: 1.5, denoise: 0.35, upscaler, own: ['scale', 'denoise', 'upscaler'], detail: false, steps: {}, ...how }
    expect((await request.post('/nyxdiffusion/finish', { data: { ids: [picture.id], how: asked } })).ok()).toBe(true)
    await settled(request)
    const { versions } = (await (await request.get(`/nyxdiffusion/picture/versions?id=${picture.id}`)).json()) as { versions: { id: string; width: number }[] }
    const last = versions.at(-1)!
    expect(last.width).toBe(1248)
    const text = await pngText(request, last.id)
    expect(text).toContain('Size: 832x1216')
    const file = await (await request.get(`/nyxdiffusion/image/${last.id}/full`)).body()
    const read = await (await request.post('/nyxdiffusion/picture/read?name=a.png', { data: file, headers: { 'Content-Type': 'application/octet-stream' } })).json()
    expect(read.take).toMatchObject({ width: 832, height: 1216 })
    return { text, read, steps: picture.params.steps, id: last.id }
  }
  const plain = await made({})
  expect(plain.text).toContain(`Denoising strength: 0.35, Hires upscale: 1.5, Hires steps: ${Math.round(plain.steps * 0.35)}, Hires upscaler: ${short}`)
  // As it was set, a share of the steps, not the number that came of it.
  expect(plain.read.take_finish).toMatchObject({ scale: 1.5, denoise: 0.35, upscaler, hires_steps: 0 })
  const twelve = await made({ hires_steps: 12 })
  expect(twelve.text).toContain('Hires steps: 12')
  expect(twelve.read.take_finish).toMatchObject({ hires_steps: 12 })
  const larger = await made({ enlarge_only: true })
  // Hires fix keeps the settings it was last pressed with: back to those before, for the files after this one.
  expect((await request.post('/nyxdiffusion/finish/settings', { data: { how: finish } })).ok()).toBe(true)
  expect(larger.text).toContain(`Postprocess upscale by: 1.5, Postprocess upscaler: ${short}`)
  expect(larger.text).not.toMatch(/Hires|Denoising/)
  expect(larger.read.take_finish).toBeUndefined()
})
