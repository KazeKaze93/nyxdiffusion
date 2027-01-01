import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test'

import { BrushMap } from '../src/stations/adjust/masks'
import { frameSlot, goTo, makeSheet, notice, open, ownSettings, results, settled, sheets, splitFrame, tab } from './helpers'

/* Small things of the page that lost something without a word: an Undo that took more than its own
 * change, a key that went to the picture under a window, an answer for what is no longer open. */

const panel = (page: Page) => page.locator('aside').last()
const nav = (page: Page) => page.getByRole('navigation', { name: 'Style packs' })
const canvas = (page: Page) => page.locator('[data-canvas]')
const top = (page: Page, name: string) => page.locator('header').first().getByRole('button', { name, exact: true })
const CARD = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAgCAIAAACHPC9vAAAAQUlEQVR4nGM8YaPBQA3ARBVTGEYNGpqBzYIppLHlBDE6b/hY0MRFTKMGEQSjYUQYjIbRiA4jxtEKkiAYfLFGNYMAVq8FmcVXzlIAAAAASUVORK5CYII=', 'base64')
const says = (page: Page, language: string) => page.addInitScript((language) => localStorage.setItem('nyxdiffusion.language', language), language)

async function picked(request: APIRequestContext, count = 1) {
  await settled(request)
  for (const { id } of (await (await request.get('/nyxdiffusion/library')).json()).tray) await request.post('/nyxdiffusion/mark', { data: { id, picked: false } })
  await makeSheet(request, 'a boat at the pier', count)
  const ids = (await sheets(request))[0].pictures.map((picture) => picture.id)
  for (const id of ids) expect((await request.post('/nyxdiffusion/mark', { data: { id, picked: true } })).ok()).toBe(true)
  return ids
}
async function fix(page: Page, id: string, tool: string) {
  await page.addInitScript((kept) => {
    if (sessionStorage.getItem('begun')) return
    sessionStorage.setItem('begun', '1')
    sessionStorage.setItem('nyxdiffusion.begun', '1'); localStorage.setItem('nyxdiffusion.station', JSON.stringify(kept))
  }, { station: 'fix', fixing: id })
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.goto('/nyxdiffusion/ui')
  await page.getByRole('button', { name: tool, exact: true }).first().click()
}
/** Answers of an address wait until `go`. */
async function held(page: Page, address: string | RegExp, answer?: object) {
  let go: () => void = () => undefined
  const gone = new Promise<void>((done) => { go = done })
  await page.route(address, async (route: Route) => { await gone; await (answer ? route.fulfill({ json: answer }) : route.continue()).catch(() => undefined) })
  return () => go()
}

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

test('[GEN-065] Undo of a preset, and of regions taken out, leaves what was chosen or typed after them', async ({ page, request }) => {
  const { cards } = await (await request.get('/nyxdiffusion/cards/find?view=1&source=&category=&q=Dragon&offset=0')).json()
  const dragon = { source: cards[0].source, name: cards[0].name }
  const kept = await request.post('/nyxdiffusion/cards/presets/save', { data: { name: 'Beasts 108', cards: [dragon], note: '', replace: true } })
  expect(kept.ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  const inRequest = (name: string) => panel(page).getByRole('button', { name: `Remove ${name}`, exact: true })
  await nav(page).getByRole('button', { name: /^Presets \d+$/ }).click()
  await page.locator('[data-preset="Beasts 108"]').getByRole('button', { name: 'Beasts 108', exact: true }).click()
  await expect(inRequest('Dragon')).toBeVisible()
  const undo = notice(page).getByRole('button', { name: 'Undo' })
  await undo.hover()
  await nav(page).getByRole('button', { name: /^All categories \d+$/ }).evaluate((button: HTMLElement) => button.click())
  await page.getByRole('button', { name: 'Griffin', exact: true }).evaluate((button: HTMLElement) => button.click())
  await expect(inRequest('Griffin')).toBeVisible()
  await undo.click()
  await expect(inRequest('Dragon')).toHaveCount(0)
  await expect(inRequest('Griffin')).toBeVisible()
  await inRequest('Griffin').click()

  await splitFrame(page)
  const words = (number: number) => page.getByRole('textbox', { name: new RegExp(`^Prompt of region ${number},`) })
  await page.getByRole('button', { name: '3 regions' }).click()
  await words(3).fill('a cat')
  await page.getByRole('button', { name: '2 regions' }).click()
  await undo.hover()
  await words(1).evaluate((field: HTMLTextAreaElement) => field.focus())
  await page.keyboard.insertText('a dog')
  await undo.click()
  await expect(words(3)).toHaveValue('a cat')
  await expect(words(1)).toHaveValue('a dog')
})

test('[GEN-066] a ControlNet taken out leaves the one that is open open', async ({ page, request }) => {
  for (const name of ['one 108', 'two 108', 'three 108']) expect((await request.post(`/nyxdiffusion/references/add?name=${encodeURIComponent(name)}.png`, { data: CARD })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  for (const [index, name] of ['one 108', 'two 108', 'three 108'].entries()) {
    await panel(page).getByRole('button', { name: 'Add a ControlNet' }).click()
    await page.getByRole('radio', { name: 'Reference images' }).click()
    await page.getByRole('button', { name: `${name}: press to choose it` }).click()
    await expect(page.getByText(new RegExp(`^ControlNet ${index + 1} · `))).toBeVisible()
  }
  await panel(page).getByRole('button', { name: 'Open ControlNet 2', exact: true }).click()
  await panel(page).getByRole('button', { name: 'Remove ControlNet 1' }).click()
  await expect(page.getByText(/^ControlNet 1 · /)).toBeVisible()
  await panel(page).getByRole('button', { name: 'Remove ControlNet 1' }).click()
  await expect(page.getByText(/^ControlNet 1 · /)).toHaveCount(0)
})

test('[GEN-067] the bones read from one Pose reference are not laid over another', async ({ page, request }) => {
  for (const name of ['walker 108', 'runner 108']) expect((await request.post(`/nyxdiffusion/references/add?name=${encodeURIComponent(name)}.png`, { data: CARD })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  await tab(page, 'Styles').click()
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'walker 108: press to use it' }).click()
  await page.getByRole('button', { name: 'runner 108: press to use it' }).click()
  const map = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    canvas.getContext('2d')!.fillRect(0, 0, 64, 64)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.route('**/regions/from-pose', (route) => route.fulfill({ json: { map, figures: 2, skeleton: CARD.toString('base64'), note: '' } }))
  await splitFrame(page)
  await page.getByRole('button', { name: 'From the pose' }).click()
  const bones = page.locator(`main img[src^="data:image/png;base64,${CARD.toString('base64').slice(0, 40)}"]`)
  await expect(bones).toHaveCount(1)
  // Another one in its place.
  await panel(page).getByRole('button', { name: /^Remove .*walker 108/ }).click()
  await expect(page.getByRole('button', { name: 'From the pose' })).toBeEnabled()
  await expect(bones).toHaveCount(0)
})

test('[ADJUST-004] a preset put on the tray and stopped half-way says on how many it is, with Undo', async ({ page, request }) => {
  const ids = await picked(request, 2)
  expect((await request.post('/nyxdiffusion/adjust/looks/save', { data: { name: 'Grain 108', stack: { v: 1, steps: [{ op: 'grain', amount: 40, size: 1 }], parts: [] } } })).ok()).toBe(true)
  const job = { id: 'job-108', kind: 'adjust', state: 'running', total: 2, done: 0, progress: 0, error: '', pictures: [], sheet: '' }
  let ended = false
  await page.route('**/nyxdiffusion/adjust/every', (route) => route.fulfill({ json: { job } }))
  await page.route('**/nyxdiffusion/jobs', (route) => route.fulfill({ json: { jobs: [ended ? { ...job, state: 'cancelled', done: 1, pictures: [ids[0]] } : job] } }))
  await fix(page, ids[0], 'Adjust')
  await page.getByRole('button', { name: /^(Preset|None)/ }).filter({ hasText: 'None' }).click()
  await page.getByRole('button', { name: 'Grain 108', exact: true }).click()
  await page.getByRole('button', { name: /Grain 108/ }).first().click()
  await page.getByRole('button', { name: /on every picture in the tray/ }).click()
  await page.getByRole('button', { name: 'Put it on 2 pictures' }).click()
  ended = true
  await expect(notice(page)).toContainText('The preset Grain 108 is on 1 picture.')
  await expect(notice(page).getByRole('button', { name: 'Undo' })).toBeVisible()
  await request.post('/nyxdiffusion/adjust/looks/delete', { data: { name: 'Grain 108' } })
})

test('[ADJUST-005] the parts of a preset that do not fit are said; a new part has a name of its own in every language', async ({ page, request }) => {
  const ids = await picked(request, 1)
  const part = (name: string) => ({ name, on: true, mask: { kind: 'gradient', invert: false, from: [0.5, 0.1], to: [0.5, 0.45] }, adjust: { brightness: 10 } })
  expect((await request.post('/nyxdiffusion/adjust/looks/save', { data: { name: 'Four 108', stack: { v: 1, steps: [], parts: ['a', 'b', 'c', 'd'].map(part) } } })).ok()).toBe(true)
  await says(page, 'ru')
  await fix(page, ids[0], 'Коррекция')
  const add = (name: string) => page.getByRole('button', { name, exact: true }).click()
  for (let number = 0; number < 3; number += 1) await add('Кисть')
  await page.getByRole('button', { name: /^Удалить.*Часть 1/ }).click()
  await add('Кисть')
  await expect(page.getByText('Часть 4', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('Часть 3', { exact: true })).toHaveCount(1)
  for (let number = 0; number < 2; number += 1) await add('Кисть')
  await page.getByRole('button', { name: 'Нет', exact: true }).first().click()
  await page.getByRole('button', { name: 'Four 108', exact: true }).click()
  await expect(notice(page)).toContainText('Не поместилось частей пресета: 1. На картинке их может быть до 8.')
  await request.post('/nyxdiffusion/adjust/looks/delete', { data: { name: 'Four 108' } })
})

test('[ADJUST-006] of two brush maps read at once the one asked for last is shown', async () => {
  const drawn: string[] = []
  const waits: Record<string, number> = { slow: 40, quick: 5 }
  const context = { clearRect: () => undefined, drawImage: (image: { src: string }) => drawn.push(image.src.split(',')[1]), getImageData: () => ({ data: [] }), putImageData: () => undefined }
  const world = globalThis as unknown as Record<string, unknown>
  const was = [world.document, world.Image]
  world.document = { createElement: () => ({ getContext: () => context }) }
  world.Image = class { src = ''; decode() { return new Promise((done) => setTimeout(done, waits[this.src.split(',')[1]])) } }
  try {
    const map = new BrushMap(4, 4)
    await Promise.all([map.load('slow'), map.load('quick')])
  } finally {
    ;[world.document, world.Image] = was
  }
  expect(drawn).toEqual(['quick'])
})

test('[EXPORT-010] Escape ends the naming of a preset alone; a watermark let go can be added again', async ({ page, request }) => {
  await makeSheet(request, 'an exported pier', 1)
  await open(page)
  await results(page)
  await page.locator('[data-tile]').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Export/ }).first().click()
  const dialog = page.getByRole('dialog').filter({ hasText: 'Watermark' })
  await dialog.getByRole('button', { name: 'Save…' }).click()
  await dialog.getByRole('textbox', { name: 'Name of the preset' }).fill('mine 108')
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('textbox', { name: 'Name of the preset' })).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'mine 108', exact: true })).toHaveCount(0)

  await dialog.getByRole('radio', { name: 'Picture', exact: true }).click()
  const file = dialog.locator('input[type=file]')
  await file.setInputFiles({ name: 'mark108.png', mimeType: 'image/png', buffer: CARD })
  await expect.poll(() => file.evaluate((field: HTMLInputElement) => field.value)).toBe('')
})

test('[UI-087] looked round in, a panorama has the keys; Space presses the button the keyboard stands on', async ({ page, request }) => {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt: 'a valley at dawn', count: 1, width: 1024, height: 512, seamless: 'across', cards: [], refs: [] } } })
  await settled(request)
  const id = (await sheets(request))[0].pictures[0].id
  const marks = async () => { const one = (await sheets(request)).flatMap((sheet) => sheet.pictures).find((picture) => picture.id === id) as unknown as { picked: boolean; rejected: boolean }; return [!!one.picked, !!one.rejected] }
  await open(page)
  await results(page)
  await page.locator(`img[src*="${id}"]`).first().dblclick()
  const large = page.getByRole('dialog', { name: 'Picture, large' })
  await large.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('button', { name: 'Look round in 360°' }).click()
  const round = page.getByRole('dialog', { name: 'Look round the panorama' })
  await expect(round).toHaveAttribute('data-state', 'shown')
  await page.keyboard.press('x')
  await page.keyboard.press('p')
  await page.waitForTimeout(500)
  expect(await marks()).toEqual([false, false])
  await page.keyboard.press('Escape')
  await expect(round).toHaveCount(0)
  await page.keyboard.press('Tab')
  const close = large.getByRole('button', { name: /^Close/ }).first()
  await close.focus()
  await page.keyboard.press('Space')
  await expect(large).toHaveCount(0)
  expect(await marks()).toEqual([false, false])
})

test('[UI-088] of several files chosen, one that cannot be read does not stop the rest', async ({ page }) => {
  await page.route('**/nyxdiffusion/import*', (route) => (route.request().url().includes('bad') ? route.fulfill({ status: 400, json: { error: 'It is no picture.' } }) : route.continue()))
  await open(page)
  await goTo(page, 'Video')
  await frameSlot(page, 'First frame').getByRole('button').first().click()
  const file = page.locator('[data-picture-sources] input[type=file]')
  const answers: string[] = []
  page.on('response', (answer) => { if (answer.url().includes('/nyxdiffusion/import')) answers.push(`${answer.status()}`) })
  await file.setInputFiles([{ name: 'bad.png', mimeType: 'image/png', buffer: CARD }, { name: 'good.png', mimeType: 'image/png', buffer: CARD }])
  await expect.poll(() => answers).toEqual(['400', '200'])
  await expect(page.getByText('Not added: bad.png')).toBeVisible()
})

test('[STYLE-031] the previews of a style closed before do not fill the window of the next', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  let go: () => void = () => undefined
  const gone = new Promise<void>((done) => { go = done })
  let hold = false
  await page.route('**/cards/made-with*', async (route) => {
    const slow = route.request().url().includes('Dragon')
    if (slow && hold) await gone
    await route.fulfill({ json: { pictures: [{ id: slow ? 'foreign108' : 'own108', picked: false, cards: [], at: 1 }] } }).catch(() => undefined)
  })
  const choosing = async (name: string) => {
    const tile = page.locator('main [data-cell]').filter({ has: page.getByRole('button', { name, exact: true }) }).first()
    await tile.click({ button: 'right' })
    const item = page.getByRole('menuitem', { name: /^Choose from pictures made with it…/ })
    await expect(item).toBeVisible()
    hold = true
    await item.click()
  }
  await choosing('Dragon')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await choosing('Griffin')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Griffin')
  const came = page.waitForResponse(/made-with.*Dragon/)
  go()
  await came
  await page.waitForTimeout(300)
  await expect(dialog.locator('img[src*="foreign108"]')).toHaveCount(0)
})

test('[STYLE-032] styles that cannot be read close the window of the previews and say why', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await nav(page).getByRole('button', { name: /^All categories \d+$/ }).click()
  const make = page.locator('main h3').getByRole('button', { name: /^Make (the missing previews \(\d+\)|previews…)$/ }).first()
  await expect(make).toBeVisible()
  // Only now: the list itself is read by the same address.
  await page.route('**/cards/find*', (route) => route.fulfill({ status: 500, json: { error: 'The disk is away.' } }))
  await make.click()
  await expect(page.getByText('The disk is away.').first()).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('[STYLE-033] of several packs added, the one that is broken is said', async ({ page }) => {
  await open(page)
  await goTo(page, 'Generate')
  await page.route('**/cards/packs/add*', (route) => (route.request().url().includes('bad') ? route.fulfill({ status: 400, json: { error: 'It has no styles.' } }) : route.fulfill({ json: { source: 'good108.csv', count: 2, already: false } })))
  await page.locator('input[type=file][accept=".csv,text/csv"]').first().setInputFiles(['bad.csv', 'good.csv'].map((name) => ({ name, mimeType: 'text/csv', buffer: Buffer.from('name,prompt') })))
  await expect(notice(page)).toContainText('Added the pack')
  await expect(page.getByText('bad.csv: It has no styles.')).toBeVisible()
})

test('[CN-013] a figure pulled against the edge of the frame keeps its shape', async ({ page, request }) => {
  expect((await request.post('/nyxdiffusion/references/add?name=posed108.png', { data: CARD })).ok()).toBe(true)
  await open(page)
  await goTo(page, 'Generate')
  await tab(page, 'Styles').click()
  await page.getByRole('button', { name: /^Reference images/ }).click()
  await page.getByRole('button', { name: 'posed108: press to use it' }).click()
  await page.getByRole('button', { name: 'Set the pose by hand' }).click()
  const dialog = page.getByRole('dialog', { name: 'Set the pose by hand' })
  await dialog.getByRole('button', { name: 'Add a figure' }).click()
  const joints = dialog.locator('circle[data-joint]')
  await expect(joints).toHaveCount(18)
  const width = async () => { const at = await joints.evaluateAll((all) => all.map((one) => Number(one.getAttribute('cx')))); return Math.max(...at) - Math.min(...at) }
  const before = await width()
  const bone = (await dialog.locator('line.cursor-move').first().boundingBox())!
  await page.mouse.move(bone.x + bone.width / 2, bone.y + bone.height / 2)
  await page.mouse.down()
  await page.mouse.move(bone.x - 1500, bone.y + bone.height / 2, { steps: 6 })
  await page.mouse.up()
  expect(Math.abs((await width()) - before)).toBeLessThan(before * 0.02)
})

test('[VIDEO-038] the end of a clip whose film is not in the list can be put back', async ({ page, request }) => {
  expect((await request.post('/nyxdiffusion/video', { data: { prompt: 'a slow river', model: 'fake-video.safetensors', count: 1, seed: 108, seconds: 1 } })).ok()).toBe(true)
  await settled(request)
  // One the library knows and the list of films does not have, as an earlier version of a film is.
  await makeSheet(request, 'an earlier version', 1)
  const id = (await sheets(request))[0].pictures[0].id
  await ownSettings(page)
  await page.addInitScript((id) => localStorage.setItem('nyxdiffusion.video.edit', JSON.stringify({ clips: [{ id, from: 0, to: 4, speed: 1 }] })), id)
  await open(page)
  await goTo(page, 'Video')
  await page.getByRole('button', { name: 'Edit video' }).click()
  const end = page.locator('[data-clip]').getByRole('slider', { name: 'End' })
  await expect(end).toHaveAttribute('aria-valuenow', '4')
  await end.focus()
  await page.keyboard.press('Home')
  await expect(end).toHaveAttribute('aria-valuenow', '0.1')
  await page.keyboard.press('End')
  await expect(end).toHaveAttribute('aria-valuenow', '4')
})

/** A line of old text picked in the Text tool, and its new text. */
async function line(page: Page) {
  const corners = [[60, 100], [220, 100], [220, 160], [60, 160]]
  await page.route('**/nyxdiffusion/text/pick', (route) => route.fulfill({ json: { recipe: { at: [140, 130] }, selection: { outline: corners, quad: corners, corners, bend: 0, color: '#222222', width: 160, height: 60 }, reading: '' } }))
  await page.route('**/nyxdiffusion/text/preview', (route) => route.fulfill({ json: { version: 1, empty: false, count: 1 } }))
  await expect(canvas(page).locator('img').first()).toBeVisible()
  const box = (await canvas(page).locator('img').first().boundingBox())!
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.17)
  await page.locator('[data-tool-panel] aside').getByRole('textbox').first().fill('PIER')
}

test('[FIX-027] a look changed right before leaving Text is kept', async ({ page, request }) => {
  const ids = await picked(request, 1)
  await fix(page, ids[0], 'Text')
  await line(page)
  const letters = page.locator('[data-tool-panel] aside').getByRole('button', { name: /^Letters/ })
  if ((await letters.count()) && (await letters.getAttribute('aria-expanded')) === 'false') await letters.click()
  await page.waitForTimeout(1200)
  const asked: string[] = []
  page.on('request', (sent) => { if (/\/text\/settings/.test(sent.url()) && sent.method() === 'POST') asked.push(sent.postData() ?? '') })
  await page.locator('[data-tool-panel] aside').getByRole('switch', { name: 'Second colour' }).click()
  await goTo(page, 'Library')
  await expect.poll(() => asked.length, { timeout: 500 }).toBe(1)
})

test('[FIX-028] a click on a corner of a line of Text moves nothing', async ({ page, request }) => {
  const ids = await picked(request, 1)
  await fix(page, ids[0], 'Text')
  await line(page)
  const grips = canvas(page).locator('svg :is(rect, circle):has(title)')
  const shape = () => grips.evaluateAll((all) => all.map((one) => ['x', 'y', 'cx', 'cy'].map((name) => Math.round(Number(one.getAttribute(name) ?? 0))).join()))
  await expect(grips).toHaveCount(6)
  const before = await shape()
  const sent: string[] = []
  page.on('request', (asking) => { if (asking.method() === 'POST' && asking.postData()?.includes('"shape"')) sent.push(asking.url()) })
  for (let index = 0; index < (await grips.count()); index += 1) {
    const at = await grips.nth(index).boundingBox()
    if (!at) continue
    await page.mouse.click(at.x + at.width / 2 + Math.min(2, at.width / 4), at.y + at.height / 2 + Math.min(2, at.height / 4))
  }
  await page.waitForTimeout(300)
  expect(sent).toEqual([])
  expect(await shape()).toEqual(before)
})

test('[FIX-029] Anatomy: a click on a handle keeps Redo; with Alt the stroke is shown as the eraser it is', async ({ page, request }) => {
  const ids = await picked(request, 1)
  await fix(page, ids[0], 'Anatomy')
  const box = (await canvas(page).locator('img').first().boundingBox())!
  const at = (x: number, y: number) => [box.x + box.width * x, box.y + box.height * y] as const
  const drag = async (from: readonly [number, number], to: readonly [number, number]) => {
    await page.mouse.move(...from)
    await page.mouse.down()
    await page.mouse.move(...to, { steps: 5 })
  }
  await page.keyboard.press('KeyR')
  await drag(at(0.3, 0.7), at(0.3, 0.4))
  await page.mouse.up()
  await page.keyboard.press('KeyR')
  await drag(at(0.7, 0.7), at(0.7, 0.4))
  await page.mouse.up()
  await top(page, 'Undo').click()
  await expect(top(page, 'Redo')).toBeEnabled()
  await page.keyboard.press('KeyV')
  const handle = canvas(page).locator('svg circle').last()
  const grip = (await handle.boundingBox())!
  await page.mouse.click(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await expect(top(page, 'Redo')).toBeEnabled()

  await page.keyboard.press('KeyM')
  await page.keyboard.down('Alt')
  await drag(at(0.4, 0.5), at(0.6, 0.5))
  await expect(canvas(page).locator('#af-mask polyline').last()).toHaveAttribute('stroke', 'black')
  await page.mouse.up()
  await page.keyboard.up('Alt')
})

test('[I18N-004] the poses, the kinds of parts and the hints of variants are in the language of the page', async ({ page, request }) => {
  const ids = await picked(request, 1)
  await says(page, 'ru')
  await fix(page, ids[0], 'Коррекция')
  await page.getByRole('button', { name: 'Градиент', exact: true }).click()
  await expect(page.getByText('градиент', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('gradient', { exact: true })).toHaveCount(0)
})

const WARM = { v: 1, steps: [{ op: 'white_balance', temperature: 40, tint: 0 }], parts: [] }

test('[ADJUST-008] a grade that was kept goes back to neutral, and that is kept', async ({ page, request }) => {
  const [id] = await picked(request, 1)
  await fix(page, id, 'Adjust')
  await expect(top(page, 'Keep')).toBeDisabled()
  expect((await request.post('/nyxdiffusion/adjust/keep', { data: { id, source: id, stack: WARM } })).ok()).toBe(true)
  await page.reload()
  await page.getByRole('button', { name: 'Adjust', exact: true }).first().click()
  const warmth = page.getByRole('slider', { name: 'Temperature', exact: true })
  await expect(warmth).toHaveAttribute('aria-valuenow', '40')
  await warmth.focus()
  for (let press = 0; press < 40; press += 1) await page.keyboard.press('ArrowLeft')
  await expect(warmth).toHaveAttribute('aria-valuenow', '0')
  await top(page, 'Keep').click()
  await expect(notice(page)).toContainText('Kept.')
  await expect(top(page, 'Keep')).toBeDisabled()
  const { tray } = await (await request.get('/nyxdiffusion/library')).json()
  expect(tray[0].adjusted).toMatchObject({ from: id, stack: { steps: [] } })
})

test('[ADJUST-009] a grade kept after Adjust was left is not asked about on closing', async ({ page, request }) => {
  const [id] = await picked(request, 1)
  await fix(page, id, 'Adjust')
  const warmth = page.getByRole('slider', { name: 'Temperature', exact: true })
  await warmth.focus()
  for (let press = 0; press < 5; press += 1) await page.keyboard.press('ArrowRight')
  const asks = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  await expect.poll(asks).toBe(true)
  const go = await held(page, '**/nyxdiffusion/adjust/keep')
  await top(page, 'Keep').click()
  await goTo(page, 'Library')
  expect(await asks()).toBe(true)
  go()
  await expect(notice(page)).toContainText('Kept.')
  await expect.poll(asks).toBe(false)
})

test('[ADDON-022] a file of presets that cannot be read is named by its copy', async ({ page, request }) => {
  const [id] = await picked(request, 1)
  await page.route('**/nyxdiffusion/adjust/looks', (route) => route.fulfill({ json: { looks: [], unusable: [], damaged: 'looks.json.damaged-2' } }))
  await fix(page, id, 'Adjust')
  await page.getByRole('button', { name: /^(Preset|None)/ }).filter({ hasText: 'None' }).click()
  await expect(page.getByText('The file with your presets is damaged. It is kept as looks.json.damaged-2 in the program’s data folder.')).toBeVisible()
})

test('[ADDON-019] a preset that cannot be used now is named with the reason, deleted and put back', async ({ page, request }) => {
  const [id] = await picked(request, 1)
  const kept = { name: 'Newer 108', stack: { v: 2, steps: [] } }
  await request.post('/nyxdiffusion/adjust/looks/restore', { data: { look: { kept } } })
  await request.post('/nyxdiffusion/adjust/looks/save', { data: { name: 'Plain 108', stack: { v: 1, steps: [], parts: [] } } })
  await fix(page, id, 'Adjust')
  const menu = page.getByRole('button', { name: /^(Preset|None)/ }).filter({ hasText: 'None' })
  await menu.click()
  const apart = page.getByRole('group', { name: 'Cannot be used now' })
  await expect(apart).toContainText('Newer 108')
  await expect(apart).toContainText('This preset was made by a newer NyxDiffusion.')
  await expect(page.getByRole('button', { name: 'Newer 108', exact: true })).toHaveCount(0)
  await apart.getByRole('button', { name: 'Delete “Newer 108”' }).click()
  await expect(notice(page)).toContainText('The preset Newer 108 is deleted.')
  await menu.click()
  await expect(page.getByRole('button', { name: 'Plain 108', exact: true })).toBeVisible()
  await expect(apart).toHaveCount(0)
  await page.keyboard.press('Escape')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(notice(page)).toHaveCount(0)
  await menu.click()
  await expect(apart).toContainText('Newer 108')
  for (const name of ['Newer 108', 'Plain 108']) await request.post('/nyxdiffusion/adjust/looks/delete', { data: { name } })
})
