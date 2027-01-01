import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test'

import { frameSlot, goTo, makeSheet, open, putFrame, settled, sheets } from './helpers'

/* The Video, Audio and Library stations, Statistics, and the settings: what was chosen is there on
 * coming back, a late answer is dropped, and a failure is said and can be tried again. */
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const busy = (route: Route) => route.fulfill({ status: 500, json: { error: 'The server is busy.' } })

async function film(request: APIRequestContext, prompt: string, seed: number) {
  const made = await request.post('/nyxdiffusion/video', { data: { prompt, model: 'fake-video.safetensors', count: 1, seed, seconds: 1 } })
  expect(made.ok()).toBe(true)
  await settled(request)
  const { sheets: found } = await (await request.get('/nyxdiffusion/videos')).json()
  return found[0].pictures[0] as { id: string; finished?: string }
}
async function picked(request: APIRequestContext, prompt: string, count: number) {
  await makeSheet(request, prompt, count)
  const ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  return ids
}
const settingsPage = async (page: Page, name: string) => {
  await goTo(page, 'Settings')
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name }).click()
}

test('[VIDEO-025] the keyframes chosen are there after another station', async ({ page, request }) => {
  const [first, second, last] = await picked(request, 'a mill by a river', 3)
  await page.addInitScript(() => localStorage.removeItem('nyxdiffusion.video.form'))
  await open(page)
  await goTo(page, 'Video')
  await putFrame(page, 'First frame', first)
  await putFrame(page, 'Last frame', last)
  await page.getByRole('button', { name: 'Add a keyframe' }).click()
  await putFrame(page, 'Keyframe 1', second)
  await goTo(page, 'Library')
  await goTo(page, 'Video')
  await expect(frameSlot(page, 'Keyframe 1').locator('img')).toHaveAttribute('src', new RegExp(second))
})

test('[VIDEO-026] a video made in full stays on the line of the editor, in place of its draft', async ({ page, request }) => {
  const one = await film(request, 'a slow river', 1040001)
  await page.addInitScript((id) => {
    if (sessionStorage.getItem('begun')) return
    sessionStorage.setItem('begun', '1')
    localStorage.setItem('nyxdiffusion.video.edit', JSON.stringify({ clips: [{ id, from: 0, to: 0.2, speed: 1, fade: 0 }], music: null, sound: true, titles: [], shape: 'film', fit: 'crop' }))
  }, one.id)
  await page.route('**/nyxdiffusion/videos', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    for (const sheet of json.sheets) for (const picture of sheet.pictures) if (picture.id === one.id) picture.finished = 'f'.repeat(16)
    await route.fulfill({ response: answer, json })
  })
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const clips = page.getByRole('main', { name: 'Video editor' }).locator('[data-clip]')
  await page.waitForTimeout(300)
  await expect(clips).toHaveCount(1)
  await expect(clips.locator('video')).toHaveAttribute('src', /f{16}/)
})

test('[VIDEO-027] subtitles of a video that cannot be heard now stay, and the failure is said', async ({ page, request }) => {
  const one = await film(request, 'a talk by a river', 1040011)
  const two = await film(request, 'a talk by a lake', 1040012)
  const clip = (id: string) => ({ id, from: 0, to: 0.2, speed: 0.25, fade: 0 })
  await page.addInitScript((edit) => localStorage.setItem('nyxdiffusion.video.edit', edit), JSON.stringify({
    clips: [clip(one.id), clip(two.id)], music: null, sound: true, shape: 'film', fit: 'crop',
    titles: [{ text: 'by the river', from: 0.1, to: 0.5, place: 'bottom', size: 'small', said: true }, { text: 'by the lake', from: 1, to: 1.4, place: 'bottom', size: 'small', said: true }],
  }))
  await page.route('**/nyxdiffusion/audio/words', (route) =>
    route.request().postData()!.includes(two.id) ? busy(route) : route.fulfill({ json: { text: '', language: 'English', lines: [{ from: 0, to: 0.1, text: 'heard anew' }] } }))
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const editor = page.getByRole('main', { name: 'Video editor' })
  await editor.getByRole('button', { name: 'Subtitles from speech' }).click()
  await expect(editor.getByRole('alert')).toContainText('The server is busy.')
  const rows = editor.getByRole('region', { name: 'Titles' }).getByRole('listitem')
  await expect(rows).toHaveCount(2)
  const said = await rows.getByRole('textbox').evaluateAll((many) => many.map((one) => (one as unknown as { value: string }).value))
  expect(said.sort()).toEqual(['by the lake', 'heard anew'])
})

test('[AUDIO-018] the words written down from a voice sample are there after another station', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('begun')) return
    sessionStorage.setItem('begun', '1')
    localStorage.setItem('nyxdiffusion.audio.form', JSON.stringify({ mode: 'speech' }))
  })
  await open(page)
  await goTo(page, 'Audio')
  const form = page.getByRole('complementary', { name: 'The sound to make' })
  await form.getByRole('combobox', { name: 'Model' }).click()
  await page.getByRole('option', { name: 'OmniVoice' }).click()
  const wave = Buffer.alloc(44 + 48000)
  wave.write('RIFF', 0, 'latin1'); wave.writeUInt32LE(36 + 48000, 4); wave.write('WAVEfmt ', 8, 'latin1'); wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22)
  wave.writeUInt32LE(16000, 24); wave.writeUInt32LE(32000, 28); wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34); wave.write('data', 36, 'latin1'); wave.writeUInt32LE(48000, 40)
  await form.getByLabel('A voice file').setInputFiles({ name: 'words of it.wav', mimeType: 'audio/wav', buffer: wave })
  await expect(form.getByRole('combobox', { name: 'Voice sample' })).toContainText('File: words of it')
  await page.route('**/nyxdiffusion/audio/words', (route) => route.fulfill({ json: { text: 'the rain in spring' } }))
  await form.getByRole('button', { name: 'Write down what is said' }).click()
  await expect(form.getByLabel(/^Words of the sample/)).toHaveValue('the rain in spring')
  await goTo(page, 'Library')
  await goTo(page, 'Audio')
  await expect(form.getByLabel(/^Words of the sample/)).toHaveValue('the rain in spring')
})

test('[LIB-002] marking pictures out of the search does not make "more" skip any', async ({ page, request }) => {
  // Upright whatever size the form was left with: a hundred wide ones nearly fit, and the next come at once.
  await makeSheet(request, 'a tin soldier', 4, { width: 832, height: 1216 })
  await open(page)
  const seen: number[] = []
  // A hundred at a time, so that there is more below; the first four are real, and can be marked.
  const { sheets: found } = await (await request.get('/nyxdiffusion/library')).json()
  const real = found[0].pictures as { id: string }[]
  const all = [...real, ...Array.from({ length: 200 }, (_, n) => ({ ...real[0], id: `${n}`.padStart(real[0].id.length, 'e') }))]
  let left = all.map((picture) => picture.id)
  await page.route('**/nyxdiffusion/library/search', async (route) => {
    const { offset } = route.request().postDataJSON() as { offset: number }
    seen.push(offset ?? 0)
    const some = left.slice(offset ?? 0, (offset ?? 0) + 100)
    await route.fulfill({ json: { pictures: all.filter((picture) => some.includes(picture.id)), total: left.length } })
  })
  await goTo(page, 'Library')
  const tiles = page.locator('[data-found]')
  const loaded = page.locator('[data-pictures]')
  await expect(loaded).toHaveAttribute('data-pictures', '100')
  const first = (await tiles.first().getAttribute('data-found'))!
  await tiles.first().hover()
  await tiles.first().getByRole('button', { name: /^Pick/ }).first().click()
  await expect.poll(async () => (await sheets(request))[0].pictures.find((picture) => picture.id === first)!.picked).toBe(true)
  left = left.filter((id) => id !== first)
  await tiles.last().scrollIntoViewIfNeeded()
  await page.mouse.wheel(0, 20000)
  await expect.poll(async () => Number(await loaded.getAttribute('data-pictures'))).toBeGreaterThanOrEqual(199)
  // Only those near the view are in the page: the seam between the two parts is gone to.
  await expect.poll(async () => {
    await loaded.evaluate((box, part) => (box.scrollTop = (box.scrollHeight * part) / 200 - box.clientHeight / 2), 100)
    const there = await tiles.evaluateAll((many) => many.map((one) => one.getAttribute('data-found')!))
    return left.slice(96, 104).filter((id) => there.filter((one) => one === id).length === 1).length
  }).toBe(8)
})

test('[LIB-003] a picture is called picked only when the library took it', async ({ page, request }) => {
  await makeSheet(request, 'a copper soldier', 1)
  await open(page)
  await goTo(page, 'Library')
  await page.getByRole('search', { name: 'Search the library' }).getByRole('textbox', { name: 'Prompt' }).fill('a copper soldier')
  const tile = page.locator('[data-found]')
  await expect(tile).toHaveCount(1)
  await page.route('**/nyxdiffusion/mark', busy)
  await tile.hover()
  await tile.getByRole('button', { name: /^Pick/ }).first().click()
  await expect(page.getByText('The server is busy.').first()).toBeVisible()
  await expect(tile.getByLabel('Picked', { exact: true })).toHaveCount(0)
})

test('[MOVE-004] the folder chosen last is the one brought over, whichever answer comes last', async ({ page }) => {
  const look = (folder: string, packs: number) => ({ folder, packs: { all: packs, new: packs, other: [] }, previews: { all: 0, new: 0 }, presets: { all: 0, new: 0 }, oldPresets: { all: 0, new: 0, names: [] }, favourites: { all: 0, new: 0 }, models: { all: 0, new: 0, folders: [] }, settings: {} })
  await page.route('**/nyxdiffusion/transfer', (route) => route.fulfill({ json: { found: ['D:\\slow', 'D:\\quick'], connected: [] } }))
  await page.route('**/nyxdiffusion/transfer/look', async (route) => {
    const { folder } = route.request().postDataJSON() as { folder: string }
    if (folder === 'D:\\slow') await new Promise((done) => setTimeout(done, 800))
    await route.fulfill({ json: look(folder, folder === 'D:\\slow' ? 77 : 5) })
  })
  await open(page)
  await settingsPage(page, 'Transfer from WebUI')
  await page.getByRole('button', { name: 'slow', exact: true }).click()
  const late = page.waitForResponse((answer) => answer.url().endsWith('/transfer/look') && answer.request().postDataJSON().folder === 'D:\\slow')
  await page.getByRole('button', { name: 'quick', exact: true }).click()
  await expect(page.locator('[data-transfer="packs"]')).toContainText('5 new of 5')
  await late
  await page.waitForTimeout(100)
  await expect(page.locator('[data-transfer="packs"]')).toContainText('5 new of 5')
})

test('[UI-068] Statistics and Storage that got no answer can be tried again', async ({ page }) => {
  await open(page)
  for (const [address, name] of [['**/nyxdiffusion/stat*', 'Statistics'], ['**/nyxdiffusion/storage*', 'Storage']] as const) {
    await page.route(address, busy)
    if (name === 'Statistics') await goTo(page, name)
    else await settingsPage(page, name)
    await expect(page.getByRole('alert').filter({ hasText: 'The server is busy.' })).toBeVisible()
    await page.unroute(address)
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'The server is busy.' })).toHaveCount(0)
  }
})

test('[UI-069] a layout that could not be saved keeps the name and the note written', async ({ page }) => {
  await open(page)
  await settingsPage(page, 'Layouts')
  await page.route('**/nyxdiffusion/setups/save', busy)
  await page.getByRole('button', { name: 'Save as a new layout' }).click()
  const name = page.getByRole('textbox', { name: 'Name', exact: true }).first() // a layout kept by another test has one too
  await name.fill('Night desk')
  await page.getByRole('button', { name: 'Save the layout' }).last().click()
  await expect(page.getByText('The server is busy.').first()).toBeVisible()
  await expect(name).toHaveValue('Night desk')
})

test('[UI-070] what Statistics counts stays chosen after another station', async ({ page, request }) => {
  await makeSheet(request, 'a counted boat', 1)
  await open(page)
  await goTo(page, 'Statistics')
  await page.getByRole('radio', { name: '7 days' }).click()
  await page.getByRole('radio', { name: 'Picked of rated' }).click()
  await goTo(page, 'Library')
  await goTo(page, 'Statistics')
  await expect(page.getByRole('radio', { name: '7 days' })).toBeChecked()
  await expect(page.getByRole('radio', { name: 'Picked of rated' })).toBeChecked()
})

test('[MESH-002] the 3D model looked at is there after another station', async ({ page, request }) => {
  await makeSheet(request, 'a cup', 1)
  const image = (await sheets(request))[0].pictures[0].id
  const { mesh } = await (await request.get('/nyxdiffusion/options')).json()
  expect((await request.post('/nyxdiffusion/mesh', { data: { model: mesh.models[0].name, image, count: 2, seed: 7 } })).ok()).toBe(true)
  await settled(request)
  await open(page)
  await goTo(page, '3D')
  await page.locator('[data-shape]').nth(1).click()
  await goTo(page, 'Library')
  await goTo(page, '3D')
  await expect(page.locator('[data-shape]').nth(1)).toHaveAttribute('aria-pressed', 'true')
})
