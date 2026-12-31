import { crc32, deflateSync } from 'node:zlib'

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { goTo, notice, open, settled } from './helpers'

// One video, sound or 3D model deleted on its own station, and the data of imported pictures read
// anew in the library. The files themselves: tests/test_library_upkeep_rust.py.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

type Made = { id: string; finished?: string; params: Record<string, unknown> }
const listed = async (request: APIRequestContext, what: 'videos' | 'sounds' | 'meshes') =>
  ((await (await request.get(`/nyxdiffusion/${what}`)).json()).sheets as { pictures: Made[] }[]).flatMap((sheet) => sheet.pictures)
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true }).last()

async function films(request: APIRequestContext, count: number, seed: number) {
  expect((await request.post('/nyxdiffusion/video', { data: { prompt: 'a slow river', model: 'fake-video.safetensors', count, seed, seconds: 1, fast: true } })).ok()).toBe(true)
  await settled(request)
  return (await listed(request, 'videos')).slice(0, count)
}

/** A second of quiet, as a .wav. */
function quiet() {
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + 16000, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(8000, 24)
  head.writeUInt32LE(16000, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(16000, 40)
  return Buffer.concat([head, Buffer.alloc(16000)])
}

test('[VIDEO-067] a video goes by its button and by Delete, the next one takes its place, Undo brings it back', async ({ page, request }) => {
  const [first, second, third] = await films(request, 3, 6100)
  const before = await listed(request, 'videos')
  await open(page)
  await goTo(page, 'Video')
  const tile = (id: string) => page.locator(`[data-film="${id}"]`)
  const panel = page.getByRole('complementary', { name: 'Chosen video' })
  await tile(second.id).click()
  await panel.getByRole('button', { name: 'Delete the video' }).click()
  await expect(tile(second.id)).toHaveCount(0)
  await expect(page.getByRole('dialog').or(page.getByRole('alertdialog'))).toHaveCount(0) // nothing hangs on it: no question
  await expect(notice(page)).toContainText('Deleted: Video, seed')
  // Its neighbour is shown and does not begin to play by itself.
  await expect(panel.locator('video')).toHaveAttribute('src', new RegExp(third.id))
  expect(await panel.locator('video').evaluate((film: HTMLVideoElement) => film.paused)).toBe(true)
  // By the key: the next one has the focus, so that it can be pressed again.
  await tile(first.id).focus()
  await page.keyboard.press('Delete')
  await expect(tile(first.id)).toHaveCount(0)
  await expect(tile(third.id)).toBeFocused()
  await undo(page).click()
  await expect(tile(first.id)).toHaveCount(1)
  await undo(page).click()
  await expect(tile(second.id)).toHaveCount(1)
  expect(await listed(request, 'videos')).toEqual(before)
})

test('[VIDEO-068] what goes with a video is said before: its full version, and what was made from it', async ({ page, request }) => {
  const [film] = await films(request, 1, 6200)
  await open(page)
  await goTo(page, 'Video')
  const tile = page.locator(`[data-film="${film.id}"]`)
  const panel = page.getByRole('complementary', { name: 'Chosen video' })
  await tile.click()
  const making = page.waitForResponse((answer) => /\/nyxdiffusion\/video/.test(answer.url()) && answer.request().method() === 'POST')
  await panel.getByRole('button', { name: 'Regenerate with all steps', exact: true }).click()
  expect((await making).ok()).toBe(true)
  await settled(request)
  await expect(tile).toContainText('finished')
  await panel.getByRole('button', { name: 'Delete the video' }).click()
  const asks = page.getByRole('alertdialog')
  await expect(asks).toContainText('Delete “Video, seed')
  await asks.getByRole('button', { name: 'Cancel' }).click()
  await expect(tile).toContainText('finished')
  // The full version alone: the draft stays, and is a draft again.
  await panel.getByRole('button', { name: 'Delete the video' }).click()
  await asks.getByRole('radio', { name: 'Only full steps' }).click()
  await asks.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(asks).toHaveCount(0)
  await expect(tile).toContainText('draft')
  await undo(page).click()
  await expect(tile).toContainText('finished')
  await panel.getByRole('button', { name: 'Delete the video' }).click()
  await expect(asks.getByRole('radio', { name: 'Draft and full steps' })).toBeChecked()
  await asks.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(tile).toHaveCount(0)
  // One that others were made from: said how many.
  const [used] = await films(request, 1, 6201)
  await page.route('**/nyxdiffusion/library/delete', (route) => route.request().postDataJSON().sure ? route.continue() : route.fulfill({ json: { ask: { versions: 0, used: 2 } } }))
  await open(page)
  await goTo(page, 'Video')
  await page.locator(`[data-film="${used.id}"]`).focus()
  await page.keyboard.press('Delete')
  await expect(asks).toContainText('2 videos were made from it. They stay and play as before')
  await asks.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.locator(`[data-film="${used.id}"]`)).toHaveCount(0)
})

test('[VIDEO-069] one that cannot be deleted stays, with the reason', async ({ page, request }) => {
  const [film] = await films(request, 1, 6300)
  await open(page)
  await goTo(page, 'Video')
  await page.route('**/nyxdiffusion/library/delete', (route) => route.fulfill({ status: 409, json: { error: 'The work in progress uses it. Wait until that ends, or cancel it first.' } }))
  await page.locator(`[data-film="${film.id}"]`).focus()
  await page.keyboard.press('Delete')
  await expect(page.getByRole('alert').filter({ hasText: 'The work in progress uses it.' })).toBeVisible()
  await expect(page.locator(`[data-film="${film.id}"]`)).toHaveCount(1)
})

test('[AUDIO-028] a sound others are said in the voice of is asked about before it goes', async ({ page, request }) => {
  const brought = await request.post('/nyxdiffusion/sounds/import?name=voice.wav', { data: quiet() })
  expect(brought.ok(), await brought.text()).toBe(true)
  const [voice] = await listed(request, 'sounds')
  const said = await request.post('/nyxdiffusion/audio', { data: { model: 'VoxCPM2', prompt: 'Good evening', count: 2, seed: 7, sample: voice.id } })
  expect(said.ok(), await said.text()).toBe(true)
  await settled(request)
  await open(page)
  await goTo(page, 'Audio')
  const row = page.locator(`[data-sound="${voice.id}"]`)
  const asks = page.getByRole('alertdialog')
  await row.getByRole('button', { name: 'Delete the sound' }).click()
  await expect(asks).toContainText('2 sounds are said in its voice. They stay and play as before')
  await asks.getByRole('button', { name: 'Cancel' }).click()
  await expect(row).toHaveCount(1)
  await row.getByRole('button', { name: 'Delete the sound' }).click()
  await asks.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(row).toHaveCount(0)
  await undo(page).click()
  await expect(row).toHaveCount(1)
})

test('[AUDIO-022] a sound that plays is deleted: it falls silent, and comes back with Undo', async ({ page, request }) => {
  for (const name of ['one', 'two']) {
    const answer = await request.post(`/nyxdiffusion/sounds/import?name=${name}.wav`, { data: quiet() })
    expect(answer.ok(), await answer.text()).toBe(true)
  }
  const [two, one] = await listed(request, 'sounds')
  await open(page)
  await goTo(page, 'Audio')
  await page.setViewportSize({ width: 1000, height: 700 })
  const row = (id: string) => page.locator(`[data-sound="${id}"]`)
  await row(two.id).getByRole('button', { name: 'Play' }).click()
  const audio = page.locator('main audio')
  await expect(audio).toHaveAttribute('src', new RegExp(two.id))
  await row(two.id).getByRole('button', { name: 'Delete the sound' }).click()
  await expect(row(two.id)).toHaveCount(0)
  await expect(audio).not.toHaveAttribute('src', /./)
  await expect(notice(page)).toContainText('Deleted: Sound two.wav')
  await undo(page).click()
  await expect(row(two.id)).toHaveCount(1)
  await row(two.id).getByRole('button', { name: 'Play' }).focus()
  await page.keyboard.press('Delete')
  await expect(row(two.id)).toHaveCount(0)
  await expect(row(one.id).getByRole('button').first()).toBeFocused()
})

test('[MESH-005] a 3D model is deleted, the next one is shown, the picture it was made from stays', async ({ page, request }) => {
  const { mesh } = await (await request.get('/nyxdiffusion/options')).json()
  const image = (await (await request.post('/nyxdiffusion/import?name=jug.png', { data: png(5) })).json()).picture.id
  expect((await request.post('/nyxdiffusion/mesh', { data: { model: mesh.models[0].name, image, count: 2, seed: 505 } })).ok()).toBe(true)
  await settled(request)
  const [first, second] = await listed(request, 'meshes')
  await open(page)
  await goTo(page, '3D')
  const row = (id: string) => page.locator(`[data-shape="${id}"]`)
  await row(first.id).click()
  await page.getByRole('main', { name: '3D model' }).getByRole('button', { name: 'Delete the 3D model' }).click()
  await expect(row(first.id)).toHaveCount(0)
  await expect(row(second.id)).toHaveAttribute('aria-pressed', 'true')
  expect((await request.get(`/nyxdiffusion/image/${image}/full`)).ok()).toBe(true)
  await undo(page).click()
  await expect(row(first.id)).toHaveCount(1)
})

/** A small picture of one colour with an A1111 text, or with none. */
function png(seed: number, words = '') {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), 8 + data.length)
    return out
  }
  const row = Buffer.alloc(1 + 64 * 3)
  for (let x = 0; x < 64; x++) row.set([(seed * 53) % 256, (seed * 97 + x) % 256, 90], 1 + x * 3)
  const head = Buffer.alloc(13)
  head.writeUInt32BE(64, 0)
  head.writeUInt32BE(64, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), ...(words ? [chunk('tEXt', Buffer.from(`parameters\0${words}`, 'latin1'))] : []),
    chunk('IDAT', deflateSync(Buffer.concat(Array(64).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}

const told = (more: object) => ({ run: 'r1', state: 'ready', done: 40, total: 40, change: 0, same: 0, values: {}, unread: {}, names: [], changed: 0, error: '', former: 0, ...more })
const toLibrary = async (page: Page) => {
  await open(page)
  await goTo(page, 'Library')
}

test('[LIB-023] the selected imported pictures are read anew: those that are right and those without data are told apart', async ({ page, request }) => {
  for (const [name, words] of [['mill.png', 'a mill by the river\nSteps: 9, Sampler: Euler a, Seed: 4, Size: 512x640'], ['bare.png', '']]) {
    expect((await request.post(`/nyxdiffusion/import?name=${name}`, { data: png(name.length * 7, words) })).ok()).toBe(true)
  }
  await toLibrary(page)
  const tiles = page.locator('[data-found]')
  for (const at of [0, 1]) await tiles.nth(at).getByRole('button').first().click({ modifiers: ['Control'] })
  await page.getByRole('button', { name: 'Reread metadata (2)' }).click()
  const box = page.getByRole('dialog', { name: 'Reread the metadata of the selected pictures' })
  await expect(box).toContainText('Nothing better was found: every picture stays as it is.')
  await expect(box.getByRole('region', { name: 'What could not be read' })).toContainText('1 picture could not be read and stays as it is')
  await expect(box).toContainText('For example: bare.png')
  await expect(box.getByRole('button', { name: /^Change/ })).toHaveCount(0)
  await box.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('button', { name: 'Reread metadata (2)' })).toBeVisible() // what was selected stays
})

test('[LIB-024] all imported: progress, what would change by value, the change, and Undo', async ({ page }) => {
  let state = told({ state: 'looking', done: 10, total: 40 })
  const asked: string[] = []
  await page.route(/\/nyxdiffusion\/library\/reread(\/\w+)?$/, (route) => {
    const what = route.request().url().split('/reread')[1]
    if (route.request().method() === 'POST') asked.push(what)
    if (what === '/write') state = told({ state: 'writing', done: 5, total: 32, change: 0 })
    if (what === '/back') return route.fulfill({ json: { back: 32 } })
    return route.fulfill({ json: state })
  })
  await toLibrary(page)
  await page.setViewportSize({ width: 1000, height: 700 })
  await page.getByRole('button', { name: 'Reread the metadata of all imported pictures' }).click()
  const box = page.getByRole('dialog', { name: 'Reread the metadata of all imported pictures' })
  await expect(box.getByRole('status')).toHaveText('Looked through 10 of 40')
  state = told({ change: 32, same: 3, values: { sampler: 30, scheduler: 30, width: 2, height: 2 }, unread: { bare: 4, gone: 1 }, names: ['a.webp', 'b.jpg'], former: 7 })
  const changes = box.getByRole('region', { name: 'What changes' })
  await expect(changes).toContainText('32 pictures change')
  await expect(changes.getByRole('listitem')).toHaveText(['Sampler30', 'Schedule type30', 'Size2'])
  await expect(box).toContainText('5 pictures could not be read and stay as they are')
  await expect(box.getByRole('button', { name: 'Bring back the former data' })).toBeVisible()
  await expect(box.getByRole('button', { name: 'Cancel' })).toBeFocused()
  // All of it is within the smallest window.
  const place = (await box.boundingBox())!
  expect(place.y).toBeGreaterThanOrEqual(0)
  expect(place.y + place.height).toBeLessThanOrEqual(700)
  await box.getByRole('button', { name: 'Change 32' }).click()
  await expect(box.getByRole('status')).toHaveText('Changed 5 of 32')
  await page.keyboard.press('Escape') // while it is being written the way to end it is Stop
  await expect(box).toBeVisible()
  state = told({ state: 'done', done: 32, total: 32, changed: 32 })
  await expect(box).toHaveCount(0)
  await expect(notice(page)).toContainText('The metadata of 32 pictures was reread.')
  await undo(page).click()
  await expect(notice(page)).toContainText('32 pictures have their former data again.')
  expect(asked).toEqual(['', '/write', '/back'])
})

test('[LIB-025] stopped, broken off, or refused: what was done is said, and nothing is left hanging', async ({ page }) => {
  let state = told({ change: 32, values: { seed: 32 } })
  await page.route(/\/nyxdiffusion\/library\/reread(\/\w+)?$/, (route) => {
    const what = route.request().url().split('/reread')[1]
    if (what === '/write') state = told({ state: 'writing', done: 5, total: 32 })
    if (what === '/stop') state = told({ state: 'stopped', done: 10, total: 32, changed: 10 })
    return route.fulfill({ json: state })
  })
  await toLibrary(page)
  const opener = page.getByRole('button', { name: 'Reread the metadata of all imported pictures' })
  const box = page.getByRole('dialog', { name: 'Reread the metadata of all imported pictures' })
  await opener.click()
  await box.getByRole('button', { name: 'Change 32' }).click()
  await box.getByRole('button', { name: 'Stop' }).click()
  await expect(box).toHaveCount(0)
  await expect(notice(page)).toContainText('Stopped: the metadata of 10 of 32 pictures was reread, the rest stay as they were.')
  // A look given up asks nothing and says nothing.
  state = told({ state: 'looking', done: 1 })
  await opener.click()
  await box.getByRole('button', { name: 'Cancel' }).click()
  await expect(box).toHaveCount(0)
  // The server is away: said in the window, with a way to go on.
  await page.route(/\/nyxdiffusion\/library\/reread$/, (route) => route.fulfill({ status: 503, json: { error: 'The engine is not there.' } }))
  await opener.click()
  await expect(box.getByRole('alert')).toContainText('The engine is not there.')
  await expect(box.getByRole('button', { name: 'Try again' })).toBeVisible()
})
